/**
 * Root module of the GETITALL API (NestJS modular monolith).
 *
 * Why it exists: every business module (identity, geography, settings, catalogue, orders, ...) plugs in here, so
 *   the whole platform runs as one process with one deploy, while each module keeps its own boundary.
 * Purpose: provide the validated settings, the release info and (when configured) the PostgreSQL pool to every
 *   module; register the platform-core services and controllers (Phase 1) the catalogue, accounts, pricing, partners, academy and imports (Phase 2), stock, cart, shop, checkout, orders and payments (Phase 3), the job queue and WhatsApp and Telegram support (0.29.0), the global login guard and the
 *   problem-details error filter; close the pool on shutdown.
 * Must never: hold business rules, or create a second database pool per module.
 * Dependencies: @nestjs/common, @getitall/env, @getitall/db. Consumers: main.ts, tests.
 */
import { DynamicModule, Inject, Module, OnApplicationShutdown, Optional } from '@nestjs/common';
import type { ReleaseInfo, RuntimeEnv } from '@getitall/env';
import { createPool } from '@getitall/db';
import type { Pool } from 'pg';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { DB_POOL, RELEASE, RUNTIME_ENV } from './tokens';
import { AccessService } from './core/access.service';
import { AuthGuard } from './core/auth.guard';
import { DbService } from './core/db.service';
import { ProblemFilter } from './core/errors';
import { AuditService } from './audit/audit.service';
import { ApprovalsService } from './approvals/approvals.service';
import { GeographyService } from './geography/geography.service';
import { AuthService } from './identity/auth.service';
import { IdentityService } from './identity/identity.service';
import { MessagingService } from './messaging/messaging.service';
import { SearchService } from './search/search.service';
import { SettingsService } from './settings/settings.service';
import { CatalogueController } from './catalogue/catalogue.controller';
import { CatalogueService } from './catalogue/catalogue.service';
import { AccountsController } from './accounts/accounts.controller';
import { AccountsService } from './accounts/accounts.service';
import { PricingController } from './pricing/pricing.controller';
import { PricingService } from './pricing/pricing.service';
import { PartnersController } from './partners/partners.controller';
import { PartnersService } from './partners/partners.service';
import { AcademyController } from './academy/academy.controller';
import { AcademyService } from './academy/academy.service';
import { AssortmentsController } from './catalogue/assortments.controller';
import { AssortmentsService } from './catalogue/assortments.service';
import { ImportsController } from './imports/imports.controller';
import { ImportsService } from './imports/imports.service';
import { InventoryController } from './inventory/inventory.controller';
import { InventoryService } from './inventory/inventory.service';
import { CartController } from './cart/cart.controller';
import { CartService } from './cart/cart.service';
import { ShopService } from './cart/shop.service';
import { OrdersController } from './orders/orders.controller';
import { OrdersService } from './orders/orders.service';
import { PaymentsController } from './payments/payments.controller';
import { PaymentsService } from './payments/payments.service';
import { FulfilmentController } from './fulfilment/fulfilment.controller';
import { FulfilmentService } from './fulfilment/fulfilment.service';
import { InvoicingService } from './invoicing/invoicing.service';
import { JobsService } from './core/jobs.service';
import { ConversationsController, SupportChannelsController } from './conversations/conversations.controller';
import { ChannelConfigService } from './conversations/channel-config.service';
import { ConversationsService } from './conversations/conversations.service';
import {
  ApprovalsController, AuditController, AuthController, GeographyController, IdentityController, SearchController, SettingsController,
} from './platform.controllers';

@Module({})
export class AppModule implements OnApplicationShutdown {
  constructor(@Optional() @Inject(DB_POOL) private readonly pool?: Pool | null) {}

  static forRoot(env: RuntimeEnv, release: ReleaseInfo): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, AuthController, GeographyController, IdentityController, ApprovalsController, SettingsController, AuditController, SearchController, CatalogueController, AccountsController, PricingController, PartnersController, AcademyController, AssortmentsController, ImportsController, InventoryController, CartController, OrdersController, PaymentsController, FulfilmentController, ConversationsController, SupportChannelsController],
      providers: [
        DbService, AccessService, AuditService, ApprovalsService, GeographyService, SettingsService, IdentityService,
        MessagingService, AuthService, SearchService, CatalogueService, AccountsService, PricingService, PartnersService, AcademyService, AssortmentsService, ImportsService,
        InventoryService, CartService, ShopService, PaymentsService, OrdersService, InvoicingService, FulfilmentService,
        JobsService, ChannelConfigService, ConversationsService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
        { provide: RUNTIME_ENV, useValue: env },
        { provide: RELEASE, useValue: release },
        { provide: DB_POOL, useValue: env.databaseUrl ? createPool(env.databaseUrl, 'getitall-api') : null },
      ],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }
}
