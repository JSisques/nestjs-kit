import type { IntegrationEvent, MessageHandler } from '@jsisques/ddd-kit/application';
import { MessageConsumerPipeline } from '@jsisques/ddd-kit/infrastructure';

/**
 * The pipeline of ddd-kit, which rejects an event that no handler takes. Otherwise the inbox would keep
 * it as processed, and the replay of a dead letter in the wrong application would lose it.
 */
export class IntegrationEventConsumer extends MessageConsumerPipeline {
  private readonly names = new Set<string>();

  override register(name: string, handler: MessageHandler): void {
    super.register(name, handler);
    this.names.add(name);
  }

  handles(name: string): boolean {
    return this.names.has(name);
  }

  override async deliver(event: IntegrationEvent): Promise<void> {
    if (!this.handles(event.name)) throw new Error(`MessagingModule: no handler takes the event "${event.name}"`);
    await super.deliver(event);
  }
}
