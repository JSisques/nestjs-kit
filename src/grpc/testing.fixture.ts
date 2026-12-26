// What the specs of /grpc share: a real client of grpc-js and the application it calls. Left out of the build.
import { once, type EventEmitter } from 'node:events';
import { connect, createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import {
  credentials,
  loadPackageDefinition,
  Metadata,
  type CallOptions,
  type ClientDuplexStream,
  type ClientReadableStream,
  type ClientUnaryCall,
  type ClientWritableStream,
  type ServiceError,
  type StatusObject,
} from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { currentExecutionContext, type ILogger } from '@jsisques/ddd-kit/application';
import { Global, Module, type INestApplication, type INestMicroservice } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';

import { connectGrpc, LOGGER, type IGrpcOptions } from './index.js';

type Adapter = () => ExpressAdapter | FastifyAdapter;

export const adapters: readonly (readonly [string, Adapter])[] = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
];

export const protoPath = fileURLToPath(new URL('./notes.fixture.proto', import.meta.url));

export const logged: { level: string; message: string; fields: Record<string, unknown> }[] = [];
const fakeLogger: ILogger = { log: (level, message, fields = {}) => void logged.push({ level, message, fields }) };

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: fakeLogger }], exports: [LOGGER] })
export class LoggerModule {}

export interface INote {
  label?: string;
  kind?: string;
  count?: number;
  size?: number;
}

export interface ISeen {
  label?: string;
  index?: number;
  correlationId?: string;
  userId?: string;
  tenantId?: string;
  inner?: string[];
  padding?: string;
}

/** What the handler sees of its context. */
export const seen = ({ label = '' }: INote, index = 0): ISeen => {
  const context = currentExecutionContext();
  return {
    label,
    index,
    ...(context?.correlationId ? { correlationId: context.correlationId } : {}),
    ...(context?.userId ? { userId: context.userId } : {}),
    ...(context?.tenantId ? { tenantId: context.tenantId } : {}),
  };
};

/** Opens once `count` have arrived, so calls really overlap. */
export const barrier = (count: number) => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return () => {
    if (--count <= 0) open();
    return opened;
  };
};

export const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};

export const freePort = async (): Promise<number> => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
};

export const isOpen = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

export interface IStarted {
  readonly app: INestApplication;
  readonly microservice: INestMicroservice;
  readonly port: number;
}

export const create = async (
  module: object,
  {
    adapter = () => new ExpressAdapter(),
    options = {},
    configure = () => {},
    abortOnError = true,
  }: {
    adapter?: Adapter;
    options?: Partial<IGrpcOptions>;
    configure?: (app: INestApplication) => void;
    /** True as in NestJS, whose application then ends the process on any error of its own methods. */
    abortOnError?: boolean;
  } = {},
): Promise<IStarted> => {
  const app: INestApplication = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError });
  const port = await freePort();
  const microservice = connectGrpc(app, { url: `127.0.0.1:${port}`, package: 'notes.v1', protoPath, ...options });
  configure(app);
  return { app, microservice, port };
};

type Client = Record<string, (...args: unknown[]) => unknown> & { close(): void };
type Constructor = new (address: string, creds: unknown, options: object) => Client;

/** The client of a service of a proto file, with one connection of its own. */
export const clientOf = (file: string, service: string, port: number): Client => {
  let node: unknown = loadPackageDefinition(loadSync(file, { enums: String }));
  for (const part of service.split('.')) node = (node as Record<string, unknown>)[part];
  // A port can be used again by a later test, which must not get the connection of an earlier one.
  return new (node as Constructor)(`127.0.0.1:${port}`, credentials.createInsecure(), { 'grpc.use_local_subchannel_pool': 1 });
};

export interface IOutcome {
  readonly messages: ISeen[];
  headers?: Metadata;
  status?: StatusObject;
}

/** Everything a call receives. `done` resolves with its status. */
export const watch = <T extends EventEmitter>(call: T, outcome: IOutcome = { messages: [] }) => {
  call.on('metadata', (metadata: Metadata) => (outcome.headers = metadata));
  call.on('data', (message: ISeen) => outcome.messages.push(message));
  // The status says it too.
  call.on('error', () => {});
  const done = new Promise<Required<IOutcome>>((resolve) =>
    call.on('status', (status: StatusObject) => {
      outcome.status = status;
      resolve(outcome as Required<IOutcome>);
    }),
  );
  return { call, outcome, done };
};

export const notesClient = (port: number) => {
  const client = clientOf(protoPath, 'notes.v1.Notes', port);
  const calls: { cancel(): void }[] = [];
  const track = <T extends { call: { cancel(): void } }>(watched: T): T => {
    calls.push(watched.call);
    return watched;
  };

  /** A call with one request and one response. */
  const single = (method: 'Unary' | 'Open' | 'ClientStream', args: unknown[]) => {
    const outcome: IOutcome = { messages: [] };
    const call = client[method]!(...args, (_error: ServiceError | null, response?: ISeen) => {
      if (response) outcome.messages.push(response);
    }) as ClientUnaryCall & ClientWritableStream<INote>;
    return track(watch(call, outcome));
  };

  return {
    unary: (note: INote = {}, metadata = new Metadata(), options: CallOptions = {}) => single('Unary', [note, metadata, options]),
    open: (note: INote = {}, metadata = new Metadata()) => single('Open', [note, metadata, {}]),
    clientStream: (metadata = new Metadata()) => single('ClientStream', [metadata, {}]),
    serverStream: (note: INote = {}, metadata = new Metadata(), options: CallOptions = {}) =>
      track(watch(client['ServerStream']!(note, metadata, options) as ClientReadableStream<ISeen>)),
    bidi: (metadata = new Metadata(), options: CallOptions = {}) =>
      track(watch(client['Bidi']!(metadata, options) as ClientDuplexStream<INote, ISeen>)),
    raw: (metadata = new Metadata()) => track(watch(client['Raw']!(metadata, {}) as ClientDuplexStream<INote, ISeen>)),
    close: () => {
      for (const call of calls.splice(0)) call.cancel();
      client.close();
    },
  };
};

export const withCorrelationId = (id: string, headers: Record<string, string> = {}): Metadata => {
  const metadata = new Metadata();
  for (const [key, value] of Object.entries({ 'x-correlation-id': id, ...headers })) metadata.set(key, value);
  return metadata;
};

/** The fields of a protobuf message: numbers for varints, bytes for the rest. */
const fields = (buffer: Buffer): [number, Buffer | number][] => {
  const all: [number, Buffer | number][] = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = buffer[at++]!;
      value |= (byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < buffer.length) {
    const tag = varint();
    if ((tag & 7) === 0) all.push([tag >> 3, varint()]);
    else {
      const length = varint();
      all.push([tag >> 3, buffer.subarray(at, (at += length))]);
    }
  }
  return all;
};

const textOf = (message: [number, Buffer | number][], field: number) => message.find(([number]) => number === field)?.[1].toString();

/** The `google.rpc.Status` of the trailers: its reason and, for an invalid request, its violations. */
export const statusDetails = (metadata: Metadata) => {
  const [value] = metadata.get('grpc-status-details-bin');
  if (value === undefined) return undefined;
  const status = fields(value as Buffer);
  const details = status.filter(([number]) => number === 3).map(([, any]) => fields(any as Buffer));
  const of = (type: string) => {
    const any = details.find((entry) => textOf(entry, 1) === `type.googleapis.com/google.rpc.${type}`);
    return any && fields(any.find(([number]) => number === 2)![1] as Buffer);
  };
  const violations = of('BadRequest')?.map(([, violation]) => {
    const parts = fields(violation as Buffer);
    return [textOf(parts, 1), textOf(parts, 2)];
  });
  return {
    code: status.find(([number]) => number === 1)?.[1],
    message: textOf(status, 2),
    reason: textOf(of('ErrorInfo') ?? [], 1),
    ...(violations ? { violations } : {}),
  };
};
