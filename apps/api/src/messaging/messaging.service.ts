/**
 * Messaging adapter: sends SMS and WhatsApp messages through the provider chosen in settings.
 *
 * Why it exists: business modules must never call a provider SDK directly (AGENTS.md); providers (MSG91, Gupshup,
 *   Twilio, Meta WhatsApp) change, so they plug in behind one contract.
 * Purpose: `log` writes the message to the service journal (until a provider is connected; one-time codes can then be
 *   read with journalctl by the server administrator); `webhook` posts a signed JSON request to a relay that calls the
 *   provider; `memory` keeps messages for tests. Every attempt is recorded (masked) in notifications.messages.
 * Must never: store full phone numbers or message text with codes in the database, or log codes when the provider is
 *   a real one.
 * Dependencies: @getitall/env, core/db, node:crypto. Consumers: identity auth (login codes), later every module.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { uuidv7 } from '@getitall/db';
import type { RuntimeEnv } from '@getitall/env';
import { RUNTIME_ENV } from '../tokens';
import { DbService } from '../core/db.service';
import { maskPhone } from '../core/validate';

export interface OutgoingMessage {
  readonly channel: 'sms' | 'whatsapp';
  readonly to: string;
  readonly template: string;
  readonly params: Record<string, string>;
  readonly text: string;
}

/** Messages captured by the memory adapter (tests only). */
export const memoryOutbox: OutgoingMessage[] = [];

@Injectable()
export class MessagingService {
  private readonly logger = new Logger('messaging');

  constructor(@Inject(RUNTIME_ENV) private readonly env: RuntimeEnv, private readonly db: DbService) {}

  async send(message: OutgoingMessage): Promise<void> {
    const provider = this.env.messagingProvider;
    let status: 'sent' | 'failed' = 'sent';
    let reference: string | null = null;
    let error: string | null = null;
    try {
      if (provider === 'memory') memoryOutbox.push(message);
      else if (provider === 'log') this.logger.warn(`[log adapter; connect a provider before launch] ${message.channel} to ${message.to}: ${message.text}`);
      else reference = await this.webhook(message);
    } catch (failure) {
      status = 'failed';
      error = (failure as Error).message.slice(0, 300);
    }
    await this.db.pool.query(
      `insert into notifications.messages (id, channel, template, recipient_masked, provider, status, provider_reference, error) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [uuidv7(), message.channel, message.template, maskPhone(message.to), provider, status, reference, error],
    );
    if (status === 'failed') throw new Error(`message not sent: ${error}`);
  }

  private async webhook(message: OutgoingMessage): Promise<string | null> {
    const body = JSON.stringify({ id: uuidv7(), channel: message.channel, to: message.to, template: message.template, params: message.params, text: message.text });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', this.env.messagingWebhookSecret!).update(`${timestamp}.${body}`).digest('hex');
    const response = await fetch(this.env.messagingWebhookUrl!, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-getitall-timestamp': timestamp, 'x-getitall-signature': `sha256=${signature}` },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`relay answered ${response.status}`);
    const answer = (await response.json().catch(() => ({}))) as { reference?: string };
    return answer.reference ?? null;
  }
}
