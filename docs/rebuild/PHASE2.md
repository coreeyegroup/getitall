# Build Phase 2: catalogue, pricing, buyers and partners · status

Phase 2 makes GETITALL able to list what it sells, for retail and institutional buyers, products and services alike.
The full specification (scope, benchmarks, decisions and exit test) is the Phase 2 specification document the owner
approved on 7 Dec 2026. It is delivered in four releases; the six open decisions use the recommended defaults, each
kept as a setting the owner can change (DEC-33).

| Release | Scope | State |
|---|---|---|
| 0.22.0 | Catalogue: category tree for products and services, attributes, brands, skills, listings with draft and review, variants and packs, service options, add-ons, legal label facts, availability by place and buyer type, optional authenticator | Done |
| 0.23.0 | Pricing and buyers: price lists by place, buyer type and quantity, business and institution buyer accounts, GST invoices details, approvals for price changes | Next |
| 0.24.0 | Partners: sellers and service partners, offers on listings, seller documents per category, offer ranking | Planned |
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
