/**
 * Shop module: what a customer sees before the cart: search and the product page, for a place.
 *
 * Why it exists: a customer in Area A must find only what sells in Area A, at the price they would pay, with its
 *   seller and stock, before they log in (blueprint Phase 3, "search, product pages").
 * Purpose: search live products by words and category, keep those available at the place, and show the retail price
 *   from the one resolver; show a product page with its published content, variants and packs, each priced, with
 *   the seller and whether it is in stock there.
 * Must never: show drafts, unpublished edits or retired variants, show a price the resolver did not give, or reveal
 *   partner details beyond the seller's shop name.
 * Dependencies: core (db, errors), catalogue (availability), pricing (resolver), inventory (stock), cart (place
 *   lookup). Consumers: cart.controller (public /shop routes).
 */
import { Injectable } from '@nestjs/common';
import { DbService } from '../core/db.service';
import { notFound } from '../core/errors';
import { CatalogueService } from '../catalogue/catalogue.service';
import { PricingService } from '../pricing/pricing.service';
import { InventoryService } from '../inventory/inventory.service';
import { CartService } from './cart.service';

@Injectable()
export class ShopService {
  constructor(
    private readonly db: DbService,
    private readonly catalogue: CatalogueService,
    private readonly pricing: PricingService,
    private readonly inventory: InventoryService,
    private readonly cart: CartService,
  ) {}

  private async place(input: { nodeId?: string | null; pincode?: string | null }) {
    return this.cart.findPlace(this.db.pool, input);
  }

  /** Live products matching the words (all words, any order) and category, available at the place, priced for retail. */
  async search(input: { q?: string; categoryId?: string; nodeId?: string | null; pincode?: string | null; limit: number; offset: number }) {
    const place = await this.place(input);
    const params: unknown[] = [];
    const where = [`i.status = 'live'`, `i.kind = 'product'`];
    const words = (input.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    for (const word of words) {
      params.push(`%${word.replace(/[%_\\]/g, '')}%`);
      where.push(`(lower(i.name) like $${params.length} or lower(i.code) like $${params.length} or lower(coalesce(b.name, '')) like $${params.length} or lower(c.name) like $${params.length})`);
    }
    if (input.categoryId) { params.push(input.categoryId); where.push(`$${params.length} = any(c.path)`); }
    const candidates = (await this.db.pool.query(
      `select i.id, i.code, i.name, c.name as "categoryName", b.name as "brandName", i.content -> 'media' -> 0 as image, i.content ->> 'description' as description
         from catalogue.items i join catalogue.categories c on c.id = i.category_id left join catalogue.brands b on b.id = i.brand_id
        where ${where.join(' and ')} order by i.name limit 400`, params)).rows;
    const results = [];
    let skipped = 0;
    for (const item of candidates) {
      if (results.length >= input.limit) break;
      const availability = await this.catalogue.availability(item.id, place.id, 'retail');
      if (!availability.available) continue;
      const offer = await this.bestOffer(item.id, place.id);
      if (!offer) continue;
      if (skipped < input.offset) { skipped++; continue; }
      results.push({ ...item, description: (item.description ?? '').slice(0, 300), ...offer });
    }
    return { place, data: results };
  }

  /** The cheapest priced variant of the item here (the price shown on a search result), with its seller and stock. */
  private async bestOffer(itemId: string, nodeId: string) {
    const variants = (await this.db.pool.query(`select id from catalogue.variants where item_id = $1 and status = 'active' order by sort_order, name`, [itemId])).rows;
    let best: { variantId: string; pricePaise: number; strikePaise: number | null; mrpPaise: number | null; sellerName: string; inStock: boolean } | null = null;
    for (const v of variants) {
      const answer = await this.pricing.resolvePrice(this.db.pool, { variantId: v.id, nodeId, quantity: 1, buyerType: 'retail' }) as Record<string, any>;
      if (answer.priceOnRequest || !answer.available) continue;
      if (!best || answer.price.unitGrossPaise < best.pricePaise) {
        const stock = await this.inventory.stockAt(this.db.pool, answer.source.sellerId ?? null, nodeId, v.id);
        best = { variantId: v.id, pricePaise: answer.price.unitGrossPaise, strikePaise: answer.strikePaise, mrpPaise: answer.item.mrpPaise, sellerName: answer.source.sellerName ?? 'GETITALL', inStock: InventoryService.stockProblem(stock, 1) === null };
      }
    }
    return best;
  }

  /** A product page at the place: published content, and every variant and pack with its price, seller and stock. */
  async item(id: string, input: { nodeId?: string | null; pincode?: string | null }) {
    const place = await this.place(input);
    const item = (await this.db.pool.query(
      `select i.id, i.code, i.name, i.kind, i.status, i.content, c.id as "categoryId", c.name as "categoryName", c.return_days as "returnDays", b.name as "brandName"
         from catalogue.items i join catalogue.categories c on c.id = i.category_id left join catalogue.brands b on b.id = i.brand_id where i.id = $1`, [id])).rows[0];
    if (!item || item.status === 'draft') throw notFound('Product');
    const availability = await this.catalogue.availability(id, place.id, 'retail');
    const variants = (await this.db.pool.query(
      `select v.id, v.code, v.name, v.attributes, v.mrp_paise as "mrpPaise", v.net_quantity as "netQuantity", v.net_unit as "netUnit"
         from catalogue.variants v where v.item_id = $1 and v.status = 'active' order by v.sort_order, v.name`, [id])).rows;
    const packs = (await this.db.pool.query(
      `select p.id, p.variant_id as "variantId", p.code, p.name, p.units, p.min_qty as "minQty", p.max_qty as "maxQty", p.step_qty as "stepQty"
         from catalogue.packs p join catalogue.variants v on v.id = p.variant_id where v.item_id = $1 and p.status = 'active' and 'retail' = any(p.buyer_types) order by p.units`, [id])).rows;
    const offers = [];
    for (const v of variants) {
      for (const pack of [null, ...packs.filter((p) => p.variantId === v.id)]) {
        const answer = await this.pricing.resolvePrice(this.db.pool, { variantId: v.id, packId: pack?.id ?? null, nodeId: place.id, quantity: pack?.minQty ?? 1, buyerType: 'retail' }) as Record<string, any>;
        if (answer.priceOnRequest) { if (!pack) offers.push({ variantId: v.id, packId: null, packName: null, available: false, priceOnRequest: true, reasons: answer.reasons }); continue; }
        const stock = await this.inventory.stockAt(this.db.pool, answer.source.sellerId ?? null, place.id, v.id);
        offers.push({
          variantId: v.id, packId: pack?.id ?? null, packName: pack?.name ?? null, packUnits: pack?.units ?? 1, minQty: pack?.minQty ?? 1, available: answer.available, priceOnRequest: false,
          reasons: answer.reasons, unitGrossPaise: answer.price.unitGrossPaise, unitNetPaise: answer.price.unitNetPaise, strikePaise: answer.strikePaise, sellerName: answer.source.sellerName ?? 'GETITALL',
          inStock: InventoryService.stockProblem(stock, (pack?.units ?? 1) * (pack?.minQty ?? 1)) === null, stockUnits: stock.tracked ? stock.units : null,
        });
      }
    }
    const content = item.content ?? {};
    return {
      place, id: item.id, code: item.code, name: item.name, kind: item.kind, categoryId: item.categoryId, categoryName: item.categoryName, brandName: item.brandName, returnDays: item.returnDays,
      description: content.description ?? '', media: content.media ?? [], attributes: content.attributes ?? {}, legal: content.legal ?? {},
      available: availability.available && item.status === 'live', reasons: availability.reasons, variants, packs, offers,
    };
  }
}
