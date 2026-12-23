import { ErrorStatusRegistry } from '@jsisques/ddd-kit/transport';

/** The statuses that the application declares, in its root module and in its features. */
export class ErrorStatuses {
  readonly registry = new ErrorStatusRegistry();
  // Apart from the registry, which also holds the statuses of ddd-kit: the application may override those.
  private readonly declared = new Map<string, number>();

  add(statuses: Readonly<Record<string, number>>): void {
    for (const [code, status] of Object.entries(statuses)) {
      const previous = this.declared.get(code);
      if (previous !== undefined && previous !== status) {
        throw new Error(`HttpErrorsModule: two statuses are declared for ${code}: ${previous} and ${status}.`);
      }
      this.declared.set(code, status);
      this.registry.register(code, status);
    }
  }
}
