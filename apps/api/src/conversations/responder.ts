/**
 * The support bot's words and how it reads a message: keywords, menu choices, order numbers, link codes, desk hours.
 *
 * Why it exists: what the bot understands and says must be predictable and testable without a database or a
 *   messenger; the conversations service decides what to do, this file decides how a message is read and phrased.
 * Purpose: `readMessage()` turns text or a button choice into one intent (stop, start, menu, person, grievance, link
 *   code, track, returns, one order, an acknowledgement to ignore, or free text); builders return the outbound
 *   messages (menu, order lists by trust level, handoff notes); `deskOpen()` and `nextOpening()` read the desk hours.
 * Must never: put an address, a full phone number or payment details into a message for a contact below the
 *   `verified` trust level, or invent facts (every order fact comes from the caller).
 * Dependencies: ./channels (types). Consumers: conversations.service, tests.
 */
import type { Choice, Outbound } from './channels';

export type Trust = 'unlinked' | 'linked' | 'verified';
export type Intent =
  | { kind: 'stop' } | { kind: 'start' } | { kind: 'menu' } | { kind: 'person' } | { kind: 'grievance' }
  | { kind: 'link'; code: string | null } | { kind: 'track' } | { kind: 'returns' } | { kind: 'order'; number: string }
  | { kind: 'ignore' } | { kind: 'free'; text: string };

export const CHOICE = { track: 'menu.track', returns: 'menu.returns', person: 'menu.person', link: 'menu.link', menu: 'menu.main' } as const;

const words = (text: string) => text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['stop', 'unsubscribe', 'stop all', 'opt out', 'optout', 'cancel messages', 'बंद', 'रोकें']);
const START = new Set(['start', 'subscribe', 'opt in', 'unstop']);
const MENU = new Set(['hi', 'hello', 'hey', 'menu', 'help', 'namaste', 'नमस्ते', 'hii', 'main menu', 'options']);
const ACK = new Set(['ok', 'okay', 'k', 'thanks', 'thank you', 'thankyou', 'thx', 'ty', 'fine', 'great', 'cool', 'got it', 'done', 'धन्यवाद', 'ठीक है', '']);
const PERSON = /\b(agent|human|person|executive|customer care|call me|talk to (a |someone|somebody|support)|speak to|real person)\b/;
const GRIEVANCE = /\b(complaint|grievance|consumer court|consumer forum|legal notice|lawyer|escalate|fraud|cheated|scam)\b/;

export function readMessage(text: string | undefined, choiceId?: string): Intent {
  if (choiceId) {
    if (choiceId === CHOICE.track) return { kind: 'track' };
    if (choiceId === CHOICE.returns) return { kind: 'returns' };
    if (choiceId === CHOICE.person) return { kind: 'person' };
    if (choiceId === CHOICE.link) return { kind: 'link', code: null };
    if (choiceId === CHOICE.menu) return { kind: 'menu' };
    const order = /^order\.(OD-\d{6,12})$/.exec(choiceId);
    if (order) return { kind: 'order', number: order[1] };
  }
  const raw = (text ?? '').trim();
  // Telegram deep link: "/start link-123456" (from the website's "Connect Telegram" button).
  const deepLink = /^\/start\s+link-(\d{6})$/i.exec(raw);
  if (deepLink) return { kind: 'link', code: deepLink[1] };
  const plain = words(raw.replace(/^\//, ''));
  if (STOP.has(plain)) return { kind: 'stop' };
  if (START.has(plain) && raw.toLowerCase() !== '/start') return { kind: 'start' };
  if (raw.toLowerCase() === '/start' || MENU.has(plain)) return { kind: 'menu' };
  if (ACK.has(plain) || /^[\p{Extended_Pictographic}\s]+$/u.test(raw)) return { kind: 'ignore' };
  const link = /^link\s*(\d{6})$/.exec(plain) ?? /^(\d{6})$/.exec(plain);
  if (link) return { kind: 'link', code: link[1] };
  if (/^link$/.test(plain)) return { kind: 'link', code: null };
  const order = /\bod-?\s?(\d{6,12})\b/i.exec(raw);
  if (order) return { kind: 'order', number: `OD-${order[1]}` };
  if (GRIEVANCE.test(plain)) return { kind: 'grievance' };
  if (PERSON.test(plain)) return { kind: 'person' };
  if (/\b(track|where is my|status|my orders?|delivery|deliver|shipped|dispatch)\b/.test(plain)) return { kind: 'track' };
  if (/\b(return|refund|money back|exchange|replace)\b/.test(plain)) return { kind: 'returns' };
  return { kind: 'free', text: raw.slice(0, 1000) };
}

const MENU_CHOICES: Choice[] = [
  { id: CHOICE.track, title: 'Track my order' },
  { id: CHOICE.returns, title: 'Returns and refunds' },
  { id: CHOICE.person, title: 'Talk to a person' },
];

export function menu(name: string | null, intro?: string): Outbound {
  const hello = intro ?? `Hello${name ? ` ${name.split(' ')[0]}` : ''}, this is GETITALL support. What do you need?`;
  return { text: `${hello}\n\nYou can also type an order number such as OD-100001, or STOP to stop messages.`, choices: MENU_CHOICES };
}

export function linkHelp(channel: 'whatsapp' | 'telegram', trust: Trust): Outbound {
  const how = 'To see your orders here, open GETITALL, go to your account, choose "Connect WhatsApp or Telegram" and send the 6-digit code you get, for example LINK 123456.';
  if (channel === 'telegram' && trust === 'unlinked') {
    return { text: `${how}\n\nOr share the phone number of your GETITALL account with the button below.`, askPhone: true };
  }
  return { text: trust === 'linked' ? `For full details (addresses, tracking and refunds), confirm it is you. ${how}` : how };
}

export interface OrderFact {
  number: string; status: string; placedAt: Date; items: number; totalPaise: number; sellerName: string;
  courierName?: string | null; awb?: string | null; trackingUrl?: string | null; shipmentStatus?: string | null;
}

const STATUS_WORDS: Record<string, string> = {
  awaiting_payment: 'waiting for payment', placed: 'placed, waiting for the seller', accepted: 'accepted by the seller', rejected: 'not accepted by the seller',
  packed: 'packed', dispatched: 'on its way', delivered: 'delivered', cancelled: 'cancelled', returned: 'returned',
  requested: 'asked for', approved: 'approved', received: 'received back', pending_approval: 'being approved', queued: 'being sent',
  sending: 'being sent', processing: 'with the bank', awaiting_transfer: 'bank transfer being made', refunded: 'refunded', failed: 'failed, our team will help',
  booked: 'booked with the courier', in_transit: 'in transit', out_for_delivery: 'out for delivery', returned_to_seller: 'returned to the seller',
};
export const statusWords = (status: string) => STATUS_WORDS[status] ?? status.replace(/_/g, ' ');
const day = (d: Date) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(d);
export const rupees = (paise: number) => `₹${Math.floor(paise / 100).toLocaleString('en-IN')}${paise % 100 ? `.${String(paise % 100).padStart(2, '0')}` : ''}`;

export function orderList(orders: OrderFact[], trust: Trust): Outbound {
  if (!orders.length) return { text: 'There are no orders on your GETITALL account yet.', choices: [{ id: CHOICE.menu, title: 'Main menu' }] };
  const lines = orders.map((o) => `${o.number} · ${day(o.placedAt)} · ${o.items} item${o.items === 1 ? '' : 's'} · ${statusWords(o.status)}`);
  const note = trust === 'verified' ? 'Choose an order for its details.' : 'Choose an order for its status. For tracking details, confirm it is you with a link code.';
  return { text: `Your latest orders:\n${lines.join('\n')}\n\n${note}`, choices: orders.slice(0, 9).map((o) => ({ id: `order.${o.number}`, title: o.number })) };
}

export function orderDetail(order: OrderFact, trust: Trust): Outbound {
  const lines = [`${order.number}: ${statusWords(order.status)}.`, `Placed ${day(order.placedAt)}, ${order.items} item${order.items === 1 ? '' : 's'}.`];
  if (trust === 'verified') {
    lines.push(`Seller: ${order.sellerName}. Total ${rupees(order.totalPaise)}.`);
    if (order.awb) lines.push(`Courier: ${order.courierName ?? 'courier'}, AWB ${order.awb}${order.shipmentStatus ? `, ${statusWords(order.shipmentStatus)}` : ''}.${order.trackingUrl ? ` Track: ${order.trackingUrl}` : ''}`);
  } else {
    lines.push('For seller, amount and tracking details, confirm it is you with a link code (type LINK).');
  }
  return { text: lines.join('\n'), choices: [{ id: CHOICE.returns, title: 'Returns and refunds' }, { id: CHOICE.person, title: 'Talk to a person' }, { id: CHOICE.menu, title: 'Main menu' }] };
}

export interface ReturnFact { number: string; orderNumber: string; status: string; refundStatus: string | null; refundPaise: number | null }
export function returnsList(items: ReturnFact[], trust: Trust, help: string): Outbound {
  const start = 'To start a return, open the order on the GETITALL website or app and choose "Return".';
  if (!items.length) return { text: `You have no returns or refunds in progress.\n\n${start}\n\n${help}`.slice(0, 4000), choices: [{ id: CHOICE.person, title: 'Talk to a person' }, { id: CHOICE.menu, title: 'Main menu' }] };
  const lines = items.map((r) => `${r.number} for ${r.orderNumber}: ${statusWords(r.status)}${r.refundStatus ? `; refund ${statusWords(r.refundStatus)}${trust === 'verified' && r.refundPaise ? ` (${rupees(r.refundPaise)})` : ''}` : ''}`);
  return { text: `Your returns and refunds:\n${lines.join('\n')}\n\n${start}`, choices: [{ id: CHOICE.person, title: 'Talk to a person' }, { id: CHOICE.menu, title: 'Main menu' }] };
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Minutes since midnight in India for a moment. */
export function istMinutes(at: Date): number {
  const shifted = new Date(at.getTime() + 330 * 60_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}
export function deskOpen(at: Date, open: string, close: string): boolean {
  const now = istMinutes(at); const o = minutes(open); const c = minutes(close);
  return o === c ? true : o < c ? now >= o && now < c : now >= o || now < c;
}
/** The next moment the desk opens (now when it is open). */
export function nextOpening(at: Date, open: string, close: string): Date {
  if (deskOpen(at, open, close)) return at;
  const wait = (minutes(open) - istMinutes(at) + 1440) % 1440;
  return new Date(at.getTime() + wait * 60_000 - (at.getTime() % 60_000));
}

export function handoffNote(queue: 'customer_experience' | 'partner_support' | 'grievance', open: boolean, openAt: string): Outbound {
  const who = queue === 'grievance' ? 'Our grievance officer has your complaint and will acknowledge it within 48 hours.'
    : queue === 'partner_support' ? 'A person from our partner support team will reply here.' : 'A person from our support team will reply here.';
  const when = open ? 'Usually within minutes during desk hours.' : `Our desk is closed now; we will reply after ${openAt} IST.`;
  return { text: `${who} ${when}\n\nWrite your question in one message, with the order number if there is one. Type MENU to go back to the bot.` };
}

export const STOPPED: Outbound = { text: 'You will not get messages from GETITALL here any more. Send START at any time to talk to us again.' };
export const NOT_UNDERSTOOD = (name: string | null) => menu(name, 'Sorry, I did not understand that. Choose an option, or type an order number such as OD-100001.');
