/**
 * One tax invoice or credit note, laid out to print or save as PDF.
 *
 * Why it exists: the buyer, the seller and finance need the GST document of an order in the form the law asks for
 *   (CGST Rules 46 and 53: number, date, seller and buyer GSTIN, place of supply, HSN, taxable value, tax by kind).
 * Purpose: show the document the API returns, unchanged, with a print button.
 * Must never: compute or change an amount (the API issued it once and it never changes), or decide who may see it.
 * Dependencies: ../../lib/*. Consumers: buyers, sellers and finance, from an order page.
 */
'use client';
import { api } from '../../lib/api';
import { money } from '../../lib/pricing';
import { Shell } from '../../lib/shell';
import Link from 'next/link';
import { Empty, ErrorNote, useLoad, useQueryParam, when } from '../../lib/ui';

interface Document {
  id: string; kind: 'invoice' | 'credit_note'; number: string; financialYear: string; orderNumber: string; invoiceNumber: string | null; sellerName: string; sellerGstin: string | null;
  sellerAddress: string | null; sellerStateCode: string | null; buyerName: string; buyerGstin: string | null; buyerAddress: string; placeOfSupply: string | null; supply: 'intra_state' | 'inter_state';
  taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number; issuedAt: string;
  lines: Array<{ description: string; hsnSac: string | null; quantity: number; gstRateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number }>;
}

export default function InvoicePage() {
  return <Shell title="Invoice"><Invoice /></Shell>;
}

function Invoice() {
  const [id] = useQueryParam('id');
  const doc = useLoad(() => (id ? api.get<Document>(`/invoices/${id}`) : Promise.resolve(null)), [id]);
  const d = doc.data;
  // Opened without a document (a bookmark or the address bar): say where invoices live instead of loading forever.
  if (!id) return <div className="card"><Empty>Invoices and credit notes open from an order. <Link href="/orders/">Go to orders</Link></Empty></div>;
  if (!d) return <div className="card"><ErrorNote error={doc.error} />{doc.error ? null : <p className="muted">Loading…</p>}</div>;
  const intra = d.supply === 'intra_state';
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{d.kind === 'invoice' ? 'Tax invoice' : 'Credit note'} {d.number}</h2>{d.orderNumber ? <Link className="button secondary no-print" href="/orders/">Back to orders</Link> : null}<button className="no-print" onClick={() => window.print()}>Print or save as PDF</button></div>
      <p>Date {when(d.issuedAt)} · financial year {d.financialYear} · order {d.orderNumber}{d.invoiceNumber ? ` · against invoice ${d.invoiceNumber}` : ''}</p>
      <div className="split">
        <div><h3>Seller</h3><p><b>{d.sellerName}</b><br />{d.sellerAddress ?? ''}<br />GSTIN {d.sellerGstin ?? 'not on file for this state'}{d.sellerStateCode ? ` · state ${d.sellerStateCode}` : ''}</p></div>
        <div><h3>Buyer</h3><p><b>{d.buyerName}</b><br />{d.buyerAddress}<br />{d.buyerGstin ? `GSTIN ${d.buyerGstin}` : 'Unregistered buyer'} · place of supply {d.placeOfSupply ?? '—'}</p></div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Item</th><th>HSN/SAC</th><th>Qty</th><th>Taxable</th><th>GST</th>{intra ? <><th>CGST</th><th>SGST</th></> : <th>IGST</th>}<th>Total</th></tr></thead>
        <tbody>{d.lines.map((l, i) => (
          <tr key={i}><td>{l.description}</td><td>{l.hsnSac ?? ''}</td><td>{l.quantity}</td><td>{money(l.taxablePaise)}</td><td>{l.gstRateBp / 100}%</td>
            {intra ? <><td>{money(l.cgstPaise)}</td><td>{money(l.sgstPaise)}</td></> : <td>{money(l.igstPaise)}</td>}<td>{money(l.totalPaise)}</td></tr>
        ))}</tbody>
        <tfoot><tr><th colSpan={3}>Total</th><th>{money(d.taxablePaise)}</th><th />{intra ? <><th>{money(d.cgstPaise)}</th><th>{money(d.sgstPaise)}</th></> : <th>{money(d.igstPaise)}</th>}<th>{money(d.totalPaise)}</th></tr></tfoot>
      </table></div>
      <p className="muted">{intra ? 'Supply within the state: CGST and SGST.' : 'Supply between states: IGST.'} Issued by GETITALL on behalf of the seller; never edited after issue.</p>
    </div>
  );
}
