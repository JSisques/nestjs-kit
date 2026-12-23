import type { Command, ICommandHandler, IEventHandler, IQueryHandler, Query } from '@jsisques/ddd-kit/application';
import type { DomainEvent } from '@jsisques/ddd-kit/domain';
import type { MessageType } from '@jsisques/ddd-kit/infrastructure';
import { SetMetadata } from '@nestjs/common';

export const COMMAND_HANDLED = Symbol('COMMAND_HANDLED');
export const QUERY_HANDLED = Symbol('QUERY_HANDLED');
export const EVENTS_HANDLED = Symbol('EVENTS_HANDLED');

type HandlerClass<THandler> = new (...args: never[]) => THandler;
type HandlerDecorator<THandler> = (target: HandlerClass<THandler>) => void;

/** Marks the only handler of a command. */
export function CommandHandler<TCommand extends Command<unknown>>(
  type: MessageType<TCommand>,
): HandlerDecorator<ICommandHandler<TCommand>> {
  return SetMetadata(COMMAND_HANDLED, type);
}

/** Marks the only handler of a query. */
export function QueryHandler<TQuery extends Query<unknown>>(type: MessageType<TQuery>): HandlerDecorator<IQueryHandler<TQuery>> {
  return SetMetadata(QUERY_HANDLED, type);
}

/** Marks a handler of one or more domain events. */
export function EventHandler<TTypes extends [MessageType<DomainEvent>, ...MessageType<DomainEvent>[]]>(
  ...types: TTypes
): HandlerDecorator<IEventHandler<InstanceType<TTypes[number]>>> {
  return SetMetadata(EVENTS_HANDLED, types);
}
