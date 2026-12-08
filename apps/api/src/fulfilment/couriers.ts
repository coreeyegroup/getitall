/**
 * Courier adapters: how a dispatched order gets its courier name, waybill number (AWB) and tracking link.
 *
 * Why it exists: local sellers ship with whoever they use today (their own van, a local courier, India Post), and an
 *   aggregator (Shiprocket, Delhivery) comes later; both must sit behind one contract so the order flow never changes
 *   (blueprint Phase 3, "courier adapter and tracking"; AGENTS.md "providers behind adapters").
 * Purpose: `manual` takes the courier and AWB the seller typed; `sandbox` invents an AWB for tests and staging and is
 *   refused on the production server. An aggregator adapter implements the same `book` later.
 * Must never: invent an AWB on production, or accept a tracking link that is not https.
 * Dependencies: @getitall/env. Consumers: fulfilment.service.
 */
import type { RuntimeEnv } from '@getitall/env';
import { badRequest, forbidden } from '../core/errors';

export type CourierName = 'manual' | 'sandbox';
export interface Booking { courierName: string; awb: string; trackingUrl: string | null }
export interface CourierInput { orderNumber: string; courierName?: string | null; awb?: string | null; trackingUrl?: string | null }
export interface Courier { readonly name: CourierName; book(input: CourierInput): Promise<Booking> }

export class ManualCourier implements Courier {
  readonly name = 'manual' as const;
  async book(input: CourierInput): Promise<Booking> {
    const courierName = input.courierName?.trim();
    const awb = input.awb?.trim().toUpperCase();
    if (!courierName || courierName.length < 2) throw badRequest('Name the courier (or "Own delivery").', [{ field: 'courierName', message: 'is required for a manual shipment' }]);
    if (!awb || !/^[A-Z0-9-]{3,40}$/.test(awb)) throw badRequest('Give the waybill (AWB) or delivery note number.', [{ field: 'awb', message: 'must be 3 to 40 letters, digits or dashes' }]);
    if (input.trackingUrl && !/^https:\/\/\S+$/.test(input.trackingUrl)) throw badRequest('The tracking link must start with https://.', [{ field: 'trackingUrl', message: 'must start with https://' }]);
    return { courierName, awb, trackingUrl: input.trackingUrl || null };
  }
}

export class SandboxCourier implements Courier {
  readonly name = 'sandbox' as const;
  async book(input: CourierInput): Promise<Booking> {
    return { courierName: 'Sandbox courier', awb: `SBX${input.orderNumber.replace(/[^0-9]/g, '')}`, trackingUrl: null };
  }
}

export function courierFor(name: CourierName, env: RuntimeEnv): Courier {
  if (name === 'sandbox') {
    if (env.environment === 'production') throw forbidden('The sandbox courier is not available on the production server.');
    return new SandboxCourier();
  }
  return new ManualCourier();
}
