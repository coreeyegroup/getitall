# Build Phase 2: catalogue, pricing, buyers and partners · status

Phase 2 makes GETITALL able to list what it sells, for retail and institutional buyers, products and services alike.
The full specification (scope, benchmarks, decisions and exit test) is the Phase 2 specification document the owner
approved on 7 Dec 2026. It is delivered in four releases; the six open decisions use the recommended defaults, each
kept as a setting the owner can change (DEC-33).

| Release | Scope | State |
|---|---|---|
| 0.22.0 | Catalogue: category tree for products and services, attributes, brands, skills, listings with draft and review, variants and packs, service options, add-ons, legal label facts, availability by place and buyer type, optional authenticator | Done |
| 0.23.0 | Pricing and buyers: price lists by buyer and place, volume breaks, rules, quotes, price history, "why this price"; business and institution accounts with sites, GSTINs, people, agreements, terms; buyer groups | Done |
| 0.24.0 | Partners: five partner types verified by part and activated by a second person, agreements, documents with expiry, payout hold, categories, coverage, offers at partner price lists, offer ranking, fourth availability switch, partner workspace in the console | Done |
| 0.25.0 | Bulk upload, academy, assortments, AMC templates, Phase 2 exit test | Done |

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

## 0.25.0 deliverables (Phase 2 complete)

| Deliverable | State | Where |
|---|---|---|
| Academy: training modules and short tests per skill; tests marked on the server, answers never sent to the person taking them; retake wait | Done (`academy.retake_wait_minutes`, default 60) | migration 007, `academy/academy.service.ts`, console Academy |
| A pass grants the skill; a trainer can grant one by hand (for example a recognised certificate, with an expiry) or revoke it with a reason | Done; role `trainer`; permissions `academy:read`, `academy:manage` | same |
| Skill gating: a service partner's offer for a service sells only while someone on their team (owner or technician) holds every skill the service names | Done, risky setting `academy.skills_required` per place (on) | `partners/partners.service.ts` |
| Bulk upload of products: a CSV template per category (attributes as `attr_<code>` columns), one row per variant | Done | `imports/rules.ts`, console Bulk import |
| Dry run: the import really runs inside a savepoint that is rolled back, so every error (cell, catalogue publish rule, code clashes) is reported on its row; the file comes back with an errors column | Done | `imports/imports.service.ts` |
| Apply in one batch, all or nothing: add, update or add and update; a blank cell keeps what is there; variant ids and packs kept | Done; a second person approves when the importer may not publish or `catalogue.publish_second_person` is on | Approvals `imports.batch.apply` |
| Revert a batch: items added are retired, items updated go back to what was live before; refused as a whole while any of them changed since | Done | same |
| Rows per file | Setting `imports.max_rows` (5,000) | `settings/registry.ts` |
| Assortments: named item lists applied to an account or buyer group, limiting them to it or only listing it; prices and quotes refuse what a limited buyer may not buy | Done | `catalogue/assortments.service.ts`, console Assortments |
| AMC templates: covered services, visits a year, response time, parts included, charged or listed, price a year or month, per site, buyer types; activated by a reviewer | Done (sold and scheduled from Phase 4) | console AMC templates |
| Phase 2 exit test | Done | `apps/api/src/phase2.spec.ts` |

Not in 0.25.0 (kept open, no capability removed): importing services and price lines by file, pack columns in the
product file (packs are edited in the listing), a separate partner site and app for the academy (the console page
serves partners now), reminders when a skill grant expires.

## 0.24.0 deliverables

| Deliverable | State | Where |
|---|---|---|
| Partner types supplier, distributor, service company, professional, centre; one partner can be several; each type open per place | Done (settings `partners.*_allowed`) | migration 006, `partners/partners.service.ts` |
| Business details, PAN, GSTIN per state (check digit, PAN match), Udyam | Done; checked by hand until a KYC provider is chosen | same |
| Bank account by cancelled cheque or penny drop; payouts held after a change until verified | Done (number sealed, last four shown); penny drop recorded by hand until a provider is chosen | same |
| Documents per type and category with expiry; expiring list | Done (`partners.documents.<type>`, `partners.document_reminder_days`); reminders by message later | console Expiring partner documents |
| Verification of each part by someone other than who entered it, with a reason | Done; every decision kept | `partners.verifications` |
| Agreement versions per type; acceptance with version, time and IP; commission and fees recorded | Done | console Partner agreements |
| Activation by a second person | Done (`partners:approve`) | Approvals |
| Go live per area for approved categories | Done: coverage (place and pincodes) and categories approved once their licences are verified | same |
| Partner offers on catalogue items at their own price list, minimum order, lead time; authorised-seller brands | Done | `partners/rules.ts` |
| Offer shown first (lowest price, nearest, own stock first, best rating) | Done (`catalogue.offer_ranking`; best rating uses the lowest price until Phase 5) | `GET /pricing/resolve` |
| Fourth availability switch: a verified partner offers it here | Done (`availability.needs_partner_offer`, off until switched on per city) | `catalogue/catalogue.service.ts` |
| Partner workspace: profile, documents, agreement, offers, requests with reasons | In the console (My partner business); the separate partners site comes later | `app/my-partner` |
| Roles `partner_onboarding_officer`, `partner_approver`; permissions `partners:*` | Done | migration 006 |
| Skills from the academy gate services | Done in 0.25.0 | `partners.offersAt` |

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
| Partner price lists (seller) | Done in 0.24.0 | `pricing.price_lists.seller_id` |
| Roles `pricing_manager`, `institutional_sales`; permissions `pricing:*`, `accounts:*` | Done | migration 005 |
