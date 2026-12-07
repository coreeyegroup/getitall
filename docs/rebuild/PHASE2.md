# Build Phase 2: catalogue, pricing, buyers and partners · status

Phase 2 makes GETITALL able to list what it sells, for retail and institutional buyers, products and services alike.
The full specification (scope, benchmarks, decisions and exit test) is the Phase 2 specification document the owner
approved on 7 Dec 2026. It is delivered in four releases; the six open decisions use the recommended defaults, each
kept as a setting the owner can change (DEC-33).

| Release | Scope | State |
|---|---|---|
| 0.22.0 | Catalogue: category tree for products and services, attributes, brands, skills, listings with draft and review, variants and packs, service options, add-ons, legal label facts, availability by place and buyer type, optional authenticator | Done |
| 0.23.0 | Pricing and buyers: price lists by buyer and place, volume breaks, rules, quotes, price history, "why this price"; business and institution accounts with sites, GSTINs, people, agreements, terms; buyer groups | Done |
| 0.24.0 | Partners: sellers and service partners, offers on listings, seller documents per category, offer ranking | Next |
| 0.25.0 | Bulk upload, academy, assortments, AMC templates, Phase 2 exit test | Planned |

## 0.22.0 deliverables

| Deliverable | State | Where |
|---|---|---|
| Category tree (product, service or both) with HSN/SAC, GST rate, packaged-goods flag, return days, buyer types, seller documents; inherited down the tree | Done | migration 004, `catalogue/catalogue.service.ts` |
| Attributes (text, number, choice, yes/no, date; required, makes variants, filter, shown) inherited by sub-categories | Done | same |
| Brands (authorised sellers only) and technician skills | Done | same |
| Listings with a draft working copy beside the live version; publish check; submit, withdraw, discard; pause, resume, retire | Done | `catalogue/content.ts`, `catalogue/catalogue.service.ts` |
| Second-person publishing | Done as the risky setting `catalogue.publish_second_person` (off: a reviewer publishes at once; on: approval `catalogue.item.publish`) | same, Approvals |
| Product variants with MRP, net quantity, barcode, weight and size; packs (single, box, carton) with buyer types and quantity rules | Done | same |
| Service options with duration; pricing method; inclusions, exclusions, checklist, crew, equipment, skills, parts; add-ons | Done | same |
| Legal Metrology label facts required for packaged goods | Done (publish check) | `catalogue/content.ts` |
| Availability by place and buyer type with dates; "off" wins; explanation for any listing and place | Done | `catalogue/availability.ts` |
| Buyer types switched by place (`buyers.retail_enabled`, `buyers.business_enabled`, `buyers.institution_enabled`) and offer ranking (`catalogue.offer_ranking`) | Settings stored now; used by pricing (0.23.0) and offers (0.24.0) | `settings/registry.ts` |
| Authenticator optional; required once a person adds one, or by setting for all staff or chosen roles; server command `admin setting` | Done | `identity/auth.service.ts`, `admin.ts` |
| Console: Catalogue categories, Products and services, listing editor, Availability by place, Brands and skills, search | Done; browser test covers the catalogue flow | `apps/console/src/app/` |
| Catalogue roles: `catalogue_manager`, `catalogue_reviewer` | Done | migration 004 |

## 0.23.0 deliverables

| Deliverable | State | Where |
|---|---|---|
| Price lists for everyone, a buyer type, a buyer group or one account; by place; GST included or not; validity dates for scheduled changes | Done | migration 005, `pricing/pricing.service.ts` |
| Lines per variant and pack with struck-through price, volume breaks, minimum, maximum and step quantities | Done | same |
| Never above MRP (checked with GST included, per item of the pack) | Done, fixed rule (not a setting) | `pricing/pricing.service.ts` |
| Rules that fill a list from another (for example business = retail − 8%, rounded to ₹…9), keeping prices set by hand | Done | `pricing/rules.ts` |
| Large changes to live prices and large quote discounts need a second person | Done: settings `pricing.max_change_bp` (20%) and `pricing.quote_discount_approval_bp` (10%) | Approvals |
| Price history for every line | Done, append-only | `pricing.price_history` |
| "Which price and why": accepted quote, account, group, buyer type, everyone; narrowest place; newest; volume break; with and without GST; every list considered; why it cannot be bought | Done | `GET /pricing/resolve`, console "Why this price?" |
| Quotes with free-text or catalogue lines, Good, Better, Best options, validity, acceptance | Done (staff record the buyer's answer until buyers log in to the shop) | `pricing/pricing.service.ts`, console Quotes |
| Business and institution accounts: sites with GSTIN (check digit and state), people with roles and sites, agreements, payment terms and buying rules (recorded), activation by a second person | Done | `accounts/accounts.service.ts`, console |
| Buyer groups of accounts and people | Done | same |
| Buyer types switched on per place (`buyers.*`) | Used by the price answer | `pricing/pricing.service.ts` |
| Partner price lists (seller) | Column in place; used from 0.24.0 | `pricing.price_lists.seller_id` |
| Roles `pricing_manager`, `institutional_sales`; permissions `pricing:*`, `accounts:*` | Done | migration 005 |
