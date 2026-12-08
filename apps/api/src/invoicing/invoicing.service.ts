/**
 * Invoicing module: GST tax invoices for dispatched orders and credit notes for received returns.
 *
 * Why it exists: every sale needs a tax invoice from its seller, and every return a credit note against it, numbered
 *   without gaps per seller and financial year and never edited afterwards (CGST Rules 46 and 53; blueprint Phase 3
 *   exit gate "correct invoice and credit note").
 * Purpose: issue the invoice when an order is dispatched (seller's state from the location the stock left, or the
 *   seller's home place; place of supply from the delivery address; CGST and SGST halves inside one state, IGST
 *   across states; the seller's GSTIN for that state from its verified tax numbers, GETITALL's from the setting
 *   `invoices.getitall_gstin`); issue a credit note for a received return with the same tax treatment as its
 *   invoice; read documents.
 * Must never: change or delete a document (database trigger), skip or reuse a number in a series, issue two invoices
 *   for one order, take an amount from the client, or use floating-point money.
 * Dependencies: core (db), settings. Consumers: fulfilment (dispatch, returns), fulfilment.controller (reading).
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import type { PoolClient } from 'pg';
import { DbService, type Db } from '../core/db.service';
import { notFound } from '../core/errors';
import { SettingsService } from '../settings/settings.service';

export interface DocumentLine { orderLineId: string; description: string; hsnSac: string | null; quantity: number; gstRateBp: number; grossPaise: number; netPaise: number }

/** Indian financial year of a date (April to March, India time): 2026-12-08 → { label: '2026-27', short: '26' }. */
export function financialYear(at: Date): { label: string; short: string } {
  const india = new Date(at.getTime() + 330 * 60_000);
  const year = india.getUTCMonth() >= 3 ? india.getUTCFullYear() : india.getUTCFullYear() - 1;
  return { label: `${year}-${String((year + 1) % 100).padStart(2, '0')}`, short: String(year % 100).padStart(2, '0') };
}

/** Splits the tax in a GST-inclusive amount: inside a state half CGST, half SGST (odd paisa to SGST); across states IGST. */
export function splitTax(grossPaise: number, netPaise: number, supply: 'intra_state' | 'inter_state') {
  const tax = grossPaise - netPaise;
  if (supply === 'inter_state') return { taxable: netPaise, cgst: 0, sgst: 0, igst: tax, total: grossPaise };
  const cgst = Math.floor(tax / 2);
  return { taxable: netPaise, cgst, sgst: tax - cgst, igst: 0, total: grossPaise };
}

const DOCUMENT = `d.id, d.kind, d.number, d.financial_year as "financialYear", d.order_id as "orderId", d.return_id as "returnId", d.invoice_id as "invoiceId", d.seller_id as "sellerId",
  d.seller_name as "sellerName", d.seller_gstin as "sellerGstin", d.seller_address as "sellerAddress", d.seller_state_code as "sellerStateCode", d.buyer_name as "buyerName",
  d.buyer_gstin as "buyerGstin", d.buyer_address as "buyerAddress", d.place_of_supply as "placeOfSupply", d.supply, d.taxable_paise::int as "taxablePaise", d.cgst_paise::int as "cgstPaise",
  d.sgst_paise::int as "sgstPaise", d.igst_paise::int as "igstPaise", d.total_paise::int as "totalPaise", d.issued_at as "issuedAt"`;

@Injectable()
export class InvoicingService {
  constructor(private readonly db: DbService, private readonly settings: SettingsService) {}

  private async stateOf(db: Db, nodeId: string | null): Promise<{ id: string; code: string | null } | null> {
    if (!nodeId) return null;
    const row = (await db.query(`select s.id, s.gst_state_code as code from geography.nodes n join geography.nodes s on s.id = any(n.path || n.id) and s.level = 'state' where n.id = $1`, [nodeId])).rows[0];
    return row ?? null;
  }

  /** The next number in a series, inside the caller's transaction (the row lock keeps the series gap-free). */
  private async next(client: PoolClient, series: string): Promise<number> {
    return (await client.query(`insert into invoicing.counters (series) values ($1) on conflict (series) do update set next_number = invoicing.counters.next_number + 1 returning next_number`, [series])).rows[0].next_number;
  }

  private async prefixFor(db: Db, sellerId: string | null): Promise<string> {
    if (!sellerId) return 'GI';
    const number = (await db.query(`select number from partners.partners where id = $1`, [sellerId])).rows[0]?.number as string;
    return `P${number.replace(/[^0-9]/g, '')}`;
  }

  /** Issues the tax invoice of an order at dispatch. `fromNodeId`: where the stock left (null when untracked). */
  async issueInvoice(client: PoolClient, input: { orderId: string; fromNodeId: string | null }) {
    const existing = (await client.query(`select id, number from invoicing.documents where order_id = $1 and kind = 'invoice'`, [input.orderId])).rows[0];
    if (existing) return existing as { id: string; number: string };
    const order = (await client.query(
      `select o.id, o.seller_id, o.node_id, o.organisation_id, c.address, c.pincode, c.contact_name, org.legal_name as org_name,
              sp.legal_name as seller_legal, sp.address as seller_address, sp.pincode as seller_pincode, sp.home_node_id
         from orders.orders o join orders.checkouts c on c.id = o.checkout_id left join accounts.organisations org on org.id = o.organisation_id
         left join partners.partners sp on sp.id = o.seller_id where o.id = $1`, [input.orderId])).rows[0];
    if (!order) throw notFound('Order');
    const delivery = await this.stateOf(client, order.node_id);
    const from = (await this.stateOf(client, input.fromNodeId)) ?? (order.seller_id ? await this.stateOf(client, order.home_node_id) : delivery);
    const supply = from?.code && delivery?.code && from.code !== delivery.code ? 'inter_state' : 'intra_state';
    let sellerName: string; let sellerGstin: string | null; let sellerAddress: string | null;
    if (order.seller_id) {
      sellerName = order.seller_legal;
      sellerAddress = order.seller_address ? `${order.seller_address}${order.seller_pincode ? ` ${order.seller_pincode}` : ''}` : null;
      sellerGstin = (await client.query(
        `select value from partners.tax_ids where partner_id = $1 and kind = 'gstin' and removed_at is null and check_status = 'verified' and ($2::text is null or left(value, 2) = $2) order by created_at limit 1`,
        [order.seller_id, from?.code ?? null])).rows[0]?.value ?? null;
    } else {
      const at = input.fromNodeId ?? from?.id ?? null;
      sellerName = await this.settings.value<string>('invoices.getitall_legal_name', null, client);
      sellerGstin = (await this.settings.value<string>('invoices.getitall_gstin', at, client)) || null;
      sellerAddress = (await this.settings.value<string>('invoices.getitall_address', at, client)) || null;
    }
    const buyerGstin = order.organisation_id
      ? (await client.query(`select gstin from accounts.sites where organisation_id = $1 and gstin is not null and status = 'active' order by (uses = 'shipping') limit 1`, [order.organisation_id])).rows[0]?.gstin ?? null
      : null;
    const lines: DocumentLine[] = (await client.query(
      `select id as "orderLineId", item_name || ' · ' || variant_name || coalesce(' · ' || pack_name, '') as description, hsn_sac as "hsnSac", quantity, gst_rate_bp as "gstRateBp",
              total_gross_paise::int as "grossPaise", total_net_paise::int as "netPaise" from orders.lines where order_id = $1 order by item_name, variant_name`, [input.orderId])).rows;
    const fy = financialYear(new Date());
    const prefix = await this.prefixFor(client, order.seller_id);
    const number = `${prefix}/${fy.short}/${await this.next(client, `${prefix}/${fy.short}`)}`;
    return this.write(client, {
      kind: 'invoice', number, financialYear: fy.label, orderId: order.id, returnId: null, invoiceId: null, sellerId: order.seller_id, sellerName, sellerGstin, sellerAddress,
      sellerStateCode: from?.code ?? null, buyerName: order.org_name ?? order.contact_name, buyerGstin, buyerAddress: `${order.address}${order.pincode ? ` ${order.pincode}` : ''}`,
      placeOfSupply: delivery?.code ?? null, supply, lines,
    });
  }

  /** Issues the credit note of a received return, with the same seller, buyer and tax treatment as its invoice. */
  async issueCreditNote(client: PoolClient, input: { orderId: string; returnId: string; lines: DocumentLine[] }) {
    const invoice = (await client.query(`select ${DOCUMENT} from invoicing.documents d where d.order_id = $1 and d.kind = 'invoice'`, [input.orderId])).rows[0];
    if (!invoice) throw notFound('Invoice');
    const fy = financialYear(new Date());
    const prefix = await this.prefixFor(client, invoice.sellerId);
    const number = `${prefix}/${fy.short}/C${await this.next(client, `${prefix}/${fy.short}/C`)}`;
    return this.write(client, {
      kind: 'credit_note', number, financialYear: fy.label, orderId: input.orderId, returnId: input.returnId, invoiceId: invoice.id, sellerId: invoice.sellerId, sellerName: invoice.sellerName,
      sellerGstin: invoice.sellerGstin, sellerAddress: invoice.sellerAddress, sellerStateCode: invoice.sellerStateCode, buyerName: invoice.buyerName, buyerGstin: invoice.buyerGstin,
      buyerAddress: invoice.buyerAddress, placeOfSupply: invoice.placeOfSupply, supply: invoice.supply, lines: input.lines,
    });
  }

  private async write(client: PoolClient, d: {
    kind: 'invoice' | 'credit_note'; number: string; financialYear: string; orderId: string; returnId: string | null; invoiceId: string | null; sellerId: string | null; sellerName: string;
    sellerGstin: string | null; sellerAddress: string | null; sellerStateCode: string | null; buyerName: string; buyerGstin: string | null; buyerAddress: string; placeOfSupply: string | null;
    supply: 'intra_state' | 'inter_state'; lines: DocumentLine[];
  }) {
    if (d.number.length > 16) throw new Error(`document number ${d.number} is longer than 16 characters`);
    const split = d.lines.map((l) => ({ line: l, tax: splitTax(l.grossPaise, l.netPaise, d.supply) }));
    const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst' | 'total') => split.reduce((a, s) => a + s.tax[k], 0);
    const id = uuidv7();
    await client.query(
      `insert into invoicing.documents (id, kind, number, financial_year, order_id, return_id, invoice_id, seller_id, seller_name, seller_gstin, seller_address, seller_state_code, buyer_name,
                                        buyer_gstin, buyer_address, place_of_supply, supply, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
      [id, d.kind, d.number, d.financialYear, d.orderId, d.returnId, d.invoiceId, d.sellerId, d.sellerName, d.sellerGstin, d.sellerAddress, d.sellerStateCode, d.buyerName, d.buyerGstin,
        d.buyerAddress, d.placeOfSupply, d.supply, sum('taxable'), sum('cgst'), sum('sgst'), sum('igst'), sum('total')]);
    for (const { line, tax } of split) {
      await client.query(
        `insert into invoicing.lines (id, document_id, order_line_id, description, hsn_sac, quantity, gst_rate_bp, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [uuidv7(), id, line.orderLineId, line.description, line.hsnSac, line.quantity, line.gstRateBp, tax.taxable, tax.cgst, tax.sgst, tax.igst, tax.total]);
    }
    return { id, number: d.number };
  }

  // ── reading (the caller checks who may see the order) ────────────────────────────────────────────────────────
  async forOrder(db: Db, orderId: string) {
    return (await db.query(`select d.id, d.kind, d.number, d.return_id as "returnId", d.total_paise::int as "totalPaise", d.issued_at as "issuedAt" from invoicing.documents d where d.order_id = $1 order by d.issued_at`, [orderId])).rows;
  }

  async document(id: string, db: Db = this.db.pool) {
    const doc = (await db.query(`select ${DOCUMENT} from invoicing.documents d where d.id = $1`, [id])).rows[0];
    if (!doc) throw notFound('Invoice');
    const lines = (await db.query(
      `select description, hsn_sac as "hsnSac", quantity, gst_rate_bp as "gstRateBp", taxable_paise::int as "taxablePaise", cgst_paise::int as "cgstPaise", sgst_paise::int as "sgstPaise",
              igst_paise::int as "igstPaise", total_paise::int as "totalPaise" from invoicing.lines where document_id = $1 order by description`, [id])).rows;
    const invoiceNumber = doc.invoiceId ? (await db.query(`select number from invoicing.documents where id = $1`, [doc.invoiceId])).rows[0]?.number ?? null : null;
    return { ...doc, invoiceNumber, lines };
  }
}
