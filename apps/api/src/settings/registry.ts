/**
 * The settings registry: every setting and feature switch the platform knows, with its default, allowed values,
 * owning department, the scopes where it may be overridden, and whether a change needs a second person.
 *
 * Why it exists: "admin can change anything, anytime" needs each changeable rule to be declared once with safe
 *   limits, so the console can show it and the settings engine can refuse a bad value (blueprint, "configuration
 *   engine"). Open business decisions D-1 to D-5 start here as settings with their agreed defaults.
 * Purpose: definitions and value validation. Modules add their own settings here as they are built.
 * Must never: declare a setting that switches off double-entry, audit, permission checks or maker-checker; those stay
 *   in code (blueprint, "What deliberately stays in code").
 * Dependencies: none. Consumers: settings.service, tests, console.
 */
export type ScopeLevel = 'platform' | 'country' | 'state' | 'city' | 'area' | 'centre';
export const ALL_SCOPES: readonly ScopeLevel[] = ['platform', 'country', 'state', 'city', 'area', 'centre'];

interface Base {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly ownerDepartment: string;
  readonly scopes: readonly ScopeLevel[];
  /** A change needs approval by a second person holding settings:change in scope. */
  readonly risky: boolean;
  readonly group: string;
}
export type SettingDefinition =
  | (Base & { readonly type: 'boolean'; readonly default: boolean })
  | (Base & { readonly type: 'integer'; readonly default: number; readonly min: number; readonly max: number; readonly unit?: string })
  | (Base & { readonly type: 'enum'; readonly default: string; readonly options: readonly string[] })
  | (Base & { readonly type: 'string'; readonly default: string; readonly maxLength: number; readonly pattern?: string });

const PLATFORM_ONLY: readonly ScopeLevel[] = ['platform'];
const PLACES: readonly ScopeLevel[] = ['platform', 'state', 'city', 'area'];

export const SETTINGS: readonly SettingDefinition[] = [
  // Group 1 · Access and login
  { key: 'identity.otp.ttl_seconds', group: 'Access and login', label: 'One-time code lifetime', description: 'How long a login code stays valid.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 300, min: 60, max: 900, unit: 'seconds' },
  { key: 'identity.otp.max_attempts', group: 'Access and login', label: 'Wrong code attempts', description: 'Wrong guesses allowed per code before it is locked.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 5, min: 1, max: 10 },
  { key: 'identity.otp.max_requests_per_15_min', group: 'Access and login', label: 'Code requests per 15 minutes', description: 'Login codes one phone number may request in 15 minutes.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 5, min: 1, max: 20 },
  { key: 'identity.session.customer_ttl_hours', group: 'Access and login', label: 'Customer and partner session length', description: 'Hours before a customer or partner must log in again.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 720, min: 1, max: 2160, unit: 'hours' },
  { key: 'identity.session.staff_ttl_hours', group: 'Access and login', label: 'Staff session length', description: 'Hours before a Core Eye staff member must log in again.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 12, min: 1, max: 72, unit: 'hours' },
  { key: 'identity.staff_mfa_required', group: 'Access and login', label: 'Authenticator required for all staff', description: 'Every staff member must confirm an authenticator-app code after their password. Off: optional, except for the roles below and for anyone who set one up (they are always asked).', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'boolean', default: false },
  { key: 'identity.mfa_required_roles', group: 'Access and login', label: 'Roles that must use an authenticator', description: 'Role codes, separated by commas (for example owner,platform_admin), whose holders must use an authenticator even when it is optional for staff. Empty: none.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: '', maxLength: 600, pattern: '^([a-z][a-z0-9_]{1,59}(,[a-z][a-z0-9_]{1,59})*)?$' },
  { key: 'identity.mfa.max_failures', group: 'Access and login', label: 'Wrong authenticator codes before lock', description: 'Wrong second-factor codes (across all sessions) before the authenticator locks and the person is logged out.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 5, min: 3, max: 10 },
  { key: 'identity.mfa.lock_minutes', group: 'Access and login', label: 'Authenticator lock time', description: 'Minutes the authenticator stays locked after too many wrong codes.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 15, min: 5, max: 1440, unit: 'minutes' },
  { key: 'identity.login.user_id_enabled', group: 'Access and login', label: 'Log in with user ID and password', description: 'Staff and partners log in with their user ID and password. If every login method is switched off, this one stays on so nobody is locked out.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'boolean', default: true },
  { key: 'identity.login.phone_code_enabled', group: 'Access and login', label: 'Log in with a mobile code', description: 'Log in with a one-time code sent to the mobile number. Switch on once an SMS provider is connected.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'boolean', default: false },
  { key: 'identity.password.min_length', group: 'Access and login', label: 'Minimum password length', description: 'Characters a new password needs at least.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 12, min: 8, max: 64, unit: 'characters' },
  { key: 'identity.password.max_failures', group: 'Access and login', label: 'Wrong passwords before lock', description: 'Wrong passwords in a row before the user ID is locked for a while.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 5, min: 3, max: 20 },
  { key: 'identity.password.lock_minutes', group: 'Access and login', label: 'Password lock time', description: 'Minutes a user ID stays locked after too many wrong passwords.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 15, min: 1, max: 1440, unit: 'minutes' },
  { key: 'identity.recovery.second_person_required', group: 'Access and login', label: 'Second administrator for account recovery', description: 'Resetting the password or authenticator of someone who holds a role waits for a second administrator. Off lets one administrator reset anyone at once (one administrator could then take over another). The server command always works.', ownerDepartment: 'infosec', scopes: PLATFORM_ONLY, risky: true, type: 'boolean', default: true },
  { key: 'identity.customer_signup_enabled', group: 'Access and login', label: 'Customer self sign-up', description: 'A new phone number may create a customer account by logging in with a mobile code (needs mobile-code login on).', ownerDepartment: 'platform_admin', scopes: PLATFORM_ONLY, risky: false, type: 'boolean', default: true },
  // Group 2 · Geography and language
  { key: 'geography.timezone', group: 'Geography and language', label: 'Time zone', description: 'Time zone for slots, cut-offs and reports (IANA name).', ownerDepartment: 'operations', scopes: ['platform', 'state', 'city'], risky: false, type: 'string', default: 'Asia/Kolkata', maxLength: 64, pattern: '^[A-Za-z_]+(/[A-Za-z_]+)*$' },
  { key: 'locale.default_language', group: 'Geography and language', label: 'Default language', description: 'Language shown before a customer chooses one.', ownerDepartment: 'marketing', scopes: ALL_SCOPES, risky: false, type: 'enum', default: 'en', options: ['en', 'hi', 'kn', 'ta', 'te', 'ml', 'mr', 'bn', 'gu', 'pa', 'or'] },
  // Group 4 · Business model (D-1) and partners (D-5)
  { key: 'commerce.business_model', group: 'Business model', label: 'Business model', description: 'Marketplace (partners sell), inventory (Core Eye sells its own stock) or hybrid. Per place; per category from Phase 2.', ownerDepartment: 'leadership', scopes: PLACES, risky: true, type: 'enum', default: 'marketplace', options: ['marketplace', 'inventory', 'hybrid'] },
  { key: 'partners.individual_providers_allowed', group: 'Partners', label: 'Individual professionals', description: 'Individual service professionals may join and take jobs.', ownerDepartment: 'partner_onboarding', scopes: PLACES, risky: false, type: 'boolean', default: true },
  { key: 'partners.agencies_allowed', group: 'Partners', label: 'Service companies (agencies)', description: 'Service companies with their own staff may join and take jobs.', ownerDepartment: 'partner_onboarding', scopes: PLACES, risky: false, type: 'boolean', default: true },
  { key: 'partners.suppliers_allowed', group: 'Partners', label: 'Suppliers (brands and manufacturers)', description: 'Brands and manufacturers may join as partners and appoint distributors (0.24.0).', ownerDepartment: 'partner_onboarding', scopes: PLACES, risky: false, type: 'boolean', default: true },
  { key: 'partners.distributors_allowed', group: 'Partners', label: 'Distributors and sellers', description: 'Distributors and sellers may join and offer stock to buyers (0.24.0).', ownerDepartment: 'partner_onboarding', scopes: PLACES, risky: false, type: 'boolean', default: true },
  { key: 'partners.centres_allowed', group: 'Partners', label: 'Centre partners', description: 'Stores, salons, dark stores and hubs may join as centre partners serving an area (0.24.0).', ownerDepartment: 'partner_onboarding', scopes: PLACES, risky: false, type: 'boolean', default: true },
  { key: 'partners.gstin_required_types', group: 'Partners', label: 'Partner types that need a GSTIN', description: 'Partner types, separated by commas, that need a verified GSTIN before activation. Every partner needs a verified PAN.', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: 'supplier,distributor', maxLength: 200, pattern: '^((supplier|distributor|service_company|professional|centre)(,(supplier|distributor|service_company|professional|centre))*)?$' },
  { key: 'partners.documents.supplier', group: 'Partners', label: 'Documents a supplier needs', description: 'Document types, separated by commas, a supplier must have verified (and in date) before activation. Category licences are set on each category.', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: 'trademark', maxLength: 600, pattern: '^([a-z][a-z0-9_]{1,39}(,[a-z][a-z0-9_]{1,39})*)?$' },
  { key: 'partners.documents.distributor', group: 'Partners', label: 'Documents a distributor needs', description: 'Document types, separated by commas, a distributor must have verified before activation. Brand authorisations and category licences are checked per offer.', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: '', maxLength: 600, pattern: '^([a-z][a-z0-9_]{1,39}(,[a-z][a-z0-9_]{1,39})*)?$' },
  { key: 'partners.documents.service_company', group: 'Partners', label: 'Documents a service company needs', description: 'Document types, separated by commas, a service company must have verified before activation (for example insurance).', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: '', maxLength: 600, pattern: '^([a-z][a-z0-9_]{1,39}(,[a-z][a-z0-9_]{1,39})*)?$' },
  { key: 'partners.documents.professional', group: 'Partners', label: 'Documents a professional needs', description: 'Document types, separated by commas, an individual professional must have verified before activation.', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: 'identity,police_check', maxLength: 600, pattern: '^([a-z][a-z0-9_]{1,39}(,[a-z][a-z0-9_]{1,39})*)?$' },
  { key: 'partners.documents.centre', group: 'Partners', label: 'Documents a centre needs', description: 'Document types, separated by commas, a centre partner must have verified before activation.', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: 'premises_proof', maxLength: 600, pattern: '^([a-z][a-z0-9_]{1,39}(,[a-z][a-z0-9_]{1,39})*)?$' },
  { key: 'partners.document_reminder_days', group: 'Partners', label: 'Warn before a document expires', description: 'Days before expiry that a partner document is listed as expiring. An expired licence stops the offers that need it at once.', ownerDepartment: 'partner_onboarding', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 30, min: 1, max: 365, unit: 'days' },
  { key: 'availability.needs_partner_offer', group: 'Catalogue', label: 'Sell only what a partner offers', description: 'On: an item is available in a place only when at least one active, verified partner offers it there (the fourth availability switch). Switch on per city once its partners are onboarded.', ownerDepartment: 'catalogue_content', scopes: PLACES, risky: true, type: 'boolean', default: false },
  { key: 'academy.skills_required', group: 'Partners', label: 'Services need the skill', description: "On: a service partner's offer for a service sells only while someone on their team (owner or technician) holds every skill the service names, from the academy or granted by a trainer.", ownerDepartment: 'academy', scopes: PLACES, risky: true, type: 'boolean', default: true },
  { key: 'academy.retake_wait_minutes', group: 'Partners', label: 'Wait before retaking a test', description: 'Minutes a person waits after a failed academy test before trying again.', ownerDepartment: 'academy', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 60, min: 0, max: 10080, unit: 'minutes' },
  { key: 'imports.max_rows', group: 'Catalogue', label: 'Rows per import', description: 'The most rows one bulk import file may have.', ownerDepartment: 'catalogue_content', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 5000, min: 10, max: 50000, unit: 'rows' },
  // Catalogue (Phase 2)
  { key: 'catalogue.publish_second_person', group: 'Catalogue', label: 'Publishing needs a second person', description: 'On: every product or service waits for a reviewer other than the person who submitted it. Off: someone who may review publishes their own submissions at once (others still wait for a reviewer).', ownerDepartment: 'catalogue_content', scopes: PLATFORM_ONLY, risky: true, type: 'boolean', default: false },
  { key: 'catalogue.offer_ranking', group: 'Catalogue', label: 'Offer shown first', description: 'When several partners offer the same item in an area, which offer a buyer sees first (used from 0.24.0).', ownerDepartment: 'catalogue_content', scopes: PLACES, risky: false, type: 'enum', default: 'lowest_price', options: ['lowest_price', 'nearest', 'best_rating', 'own_stock_first'] },
  { key: 'buyers.retail_enabled', group: 'Buyers', label: 'Retail customers', description: 'People buying for themselves may buy here.', ownerDepartment: 'leadership', scopes: PLACES, risky: true, type: 'boolean', default: true },
  { key: 'buyers.business_enabled', group: 'Buyers', label: 'Business buyers', description: 'Shops, offices and other businesses with a verified GSTIN may buy here at business prices (0.23.0).', ownerDepartment: 'leadership', scopes: PLACES, risky: true, type: 'boolean', default: false },
  { key: 'buyers.institution_enabled', group: 'Buyers', label: 'Institutions', description: 'Schools, hospitals, hotels, associations and companies may buy here on their own agreements (0.23.0).', ownerDepartment: 'leadership', scopes: PLACES, risky: true, type: 'boolean', default: false },
  { key: 'pricing.max_change_bp', group: 'Pricing', label: 'Largest price change without approval', description: 'A change to a live price line bigger than this, up or down, waits for a second person. In basis points: 2000 = 20%.', ownerDepartment: 'finance', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 2000, min: 0, max: 10000, unit: 'basis points' },
  { key: 'pricing.quote_discount_approval_bp', group: 'Pricing', label: 'Quote discount needing approval', description: 'A quote whose price is more than this below the list price waits for a second person before it is sent. In basis points: 1000 = 10%.', ownerDepartment: 'finance', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 1000, min: 0, max: 10000, unit: 'basis points' },
  { key: 'pricing.business_gst_display', group: 'Pricing', label: 'Prices shown to business buyers', description: 'Whether business and institution buyers see prices with GST, without GST, or both.', ownerDepartment: 'finance', scopes: PLACES, risky: false, type: 'enum', default: 'both', options: ['both', 'with_gst', 'without_gst'] },
  { key: 'pricing.quote_validity_days', group: 'Pricing', label: 'Quote valid for', description: 'Days a new quote stays valid unless its maker sets another date.', ownerDepartment: 'b2b_sales', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 15, min: 1, max: 365, unit: 'days' },
  // Stock (Phase 3)
  { key: 'inventory.write_off_approval_units', group: 'Stock', label: 'Write-off needing approval', description: 'A stock write-off or downward correction of more units than this waits for a second person.', ownerDepartment: 'supply_chain', scopes: PLATFORM_ONLY, risky: true, type: 'integer', default: 50, min: 0, max: 1000000, unit: 'units' },
  { key: 'inventory.untracked_sells', group: 'Stock', label: 'Sell items without a stock record', description: 'On: a seller with no stock record for an item at a location serving the place still sells it (made to order, or the seller keeps stock elsewhere). Off: only stock on hand sells. Stock that is recorded is always checked.', ownerDepartment: 'supply_chain', scopes: PLACES, risky: true, type: 'boolean', default: true },
  { key: 'cart.max_lines', group: 'Cart and checkout', label: 'Lines in one cart', description: 'The most different items one cart may hold.', ownerDepartment: 'operations', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 100, min: 5, max: 1000, unit: 'lines' },
  // Group 10 · Cart (D-4)
  { key: 'cart.unified_multi_seller', group: 'Cart and checkout', label: 'One cart for products and services from many sellers', description: 'Off: products and services check out separately, one seller per cart.', ownerDepartment: 'leadership', scopes: PLACES, risky: true, type: 'boolean', default: true },
  { key: 'checkout.payment_minutes', group: 'Cart and checkout', label: 'Time to pay', description: 'Minutes stock is held for a customer while they pay online. Unpaid checkouts then expire and the stock is released.', ownerDepartment: 'operations', scopes: PLATFORM_ONLY, risky: false, type: 'integer', default: 15, min: 5, max: 1440, unit: 'minutes' },
  { key: 'payments.gateway', group: 'Payments', label: 'Payment gateway', description: 'Gateway for online payments here. sandbox takes no money and is refused on the production server; razorpay and cashfree need their keys in platform.env.', ownerDepartment: 'finance', scopes: PLACES, risky: true, type: 'enum', default: 'sandbox', options: ['sandbox', 'razorpay', 'cashfree'] },
  { key: 'payments.gateway_fallback', group: 'Payments', label: 'Second payment gateway', description: 'Used when the first gateway has no keys on this server or does not answer when the order is created. none: no second gateway.', ownerDepartment: 'finance', scopes: PLACES, risky: true, type: 'enum', default: 'none', options: ['none', 'sandbox', 'razorpay', 'cashfree'] },
  { key: 'payments.cod_enabled', group: 'Payments', label: 'Cash on delivery', description: 'Customers may pay in cash when the order is delivered.', ownerDepartment: 'finance', scopes: PLACES, risky: true, type: 'boolean', default: false },
  { key: 'payments.cod_max_paise', group: 'Payments', label: 'Largest cash-on-delivery order', description: 'Checkouts above this total must be paid online. In paise: 500000 = ₹5,000.', ownerDepartment: 'finance', scopes: PLACES, risky: true, type: 'integer', default: 500000, min: 0, max: 100000000, unit: 'paise' },
  { key: 'payments.refund_approval_paise', group: 'Payments', label: 'Refund needing a second person', description: 'A refund for a return, or for a payment that arrived too late, above this amount waits for a second person with payments:refund. Refunds for a rejected or cancelled order go back automatically. In paise: 500000 = ₹5,000.', ownerDepartment: 'finance', scopes: PLACES, risky: true, type: 'integer', default: 500000, min: 0, max: 100000000, unit: 'paise' },
  { key: 'invoices.getitall_legal_name', group: 'Invoices', label: 'GETITALL legal name on invoices', description: 'Name printed as the seller on invoices for what GETITALL sells itself.', ownerDepartment: 'finance', scopes: PLATFORM_ONLY, risky: true, type: 'string', default: 'GETITALL', maxLength: 200 },
  { key: 'invoices.getitall_gstin', group: 'Invoices', label: 'GETITALL GSTIN', description: 'GETITALL\'s GSTIN in this state, printed on invoices for stock shipped from here. Set it at each state where GETITALL keeps stock. Empty: invoices are issued without a GSTIN and listed as such.', ownerDepartment: 'finance', scopes: ['platform', 'state'], risky: true, type: 'string', default: '', maxLength: 15, pattern: '^([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$' },
  { key: 'invoices.getitall_address', group: 'Invoices', label: 'GETITALL address on invoices', description: 'GETITALL\'s registered address in this state, printed on its invoices.', ownerDepartment: 'finance', scopes: ['platform', 'state'], risky: false, type: 'string', default: '', maxLength: 500 },
  { key: 'returns.open', group: 'Cart and checkout', label: 'Customers may return products', description: 'On: a delivered product may be returned within its category\'s return days. Off: no new returns here (returns already asked for go on).', ownerDepartment: 'operations', scopes: PLACES, risky: false, type: 'boolean', default: true },
  // Group 12 · Delivery promises (D-3)
  { key: 'delivery.scheduled_enabled', group: 'Delivery promises', label: 'Scheduled delivery', description: 'Customers may choose a delivery day and window.', ownerDepartment: 'operations', scopes: ALL_SCOPES, risky: false, type: 'boolean', default: true },
  { key: 'delivery.same_day_enabled', group: 'Delivery promises', label: 'Same-day delivery', description: 'Orders before the cut-off arrive the same day.', ownerDepartment: 'operations', scopes: ALL_SCOPES, risky: false, type: 'boolean', default: true },
  { key: 'delivery.same_day_cutoff', group: 'Delivery promises', label: 'Same-day cut-off', description: 'Local time (HH:MM) after which same-day becomes next-day.', ownerDepartment: 'operations', scopes: ALL_SCOPES, risky: false, type: 'string', default: '14:00', maxLength: 5, pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
  { key: 'delivery.quick_enabled', group: 'Delivery promises', label: 'Quick delivery (minutes)', description: 'Dark-store delivery within the promised minutes.', ownerDepartment: 'operations', scopes: ALL_SCOPES, risky: false, type: 'boolean', default: false },
  { key: 'delivery.quick_promise_minutes', group: 'Delivery promises', label: 'Quick delivery promise', description: 'Minutes promised when quick delivery is on.', ownerDepartment: 'operations', scopes: ALL_SCOPES, risky: false, type: 'integer', default: 30, min: 10, max: 120, unit: 'minutes' },
  // Feature switches
  { key: 'feature.console_global_search', group: 'Feature switches', label: 'Console global search', description: 'Search box across places, people, roles and settings in the console.', ownerDepartment: 'engineering', scopes: PLATFORM_ONLY, risky: false, type: 'boolean', default: true },
  { key: 'feature.customer_ordering', group: 'Feature switches', label: 'Customer ordering open', description: 'Customers may place orders and bookings (switched on per area at launch).', ownerDepartment: 'operations', scopes: PLACES, risky: true, type: 'boolean', default: false },
];

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

export function settingDefinition(key: string): SettingDefinition | undefined {
  return BY_KEY.get(key);
}

/** Returns an error message when the value does not fit the definition. */
export function valueProblem(def: SettingDefinition, value: unknown): string | undefined {
  switch (def.type) {
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'must be true or false';
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'must be a whole number';
      return value < def.min || value > def.max ? `must be from ${def.min} to ${def.max}` : undefined;
    case 'enum':
      return typeof value === 'string' && def.options.includes(value) ? undefined : `must be one of ${def.options.join(', ')}`;
    case 'string':
      if (typeof value !== 'string' || value.length > def.maxLength) return `must be text of at most ${def.maxLength} characters`;
      return def.pattern && !new RegExp(def.pattern).test(value) ? 'has the wrong format' : undefined;
  }
}
