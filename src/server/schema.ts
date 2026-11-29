// Generated with auth@1.7.23, then reviewed for application constraints and UTC instants.
import { relations, sql } from "drizzle-orm";
import {
  pgTable,
  check,
  text,
  bigint,
  timestamp,
  boolean,
  integer,
  index,
  date,
  unique,
} from "drizzle-orm/pg-core";

import {
  MEASUREMENT_CEILINGS,
  MEASUREMENT_UNITS,
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_NAME_MAX_LENGTH,
} from "../templates";
import { DEFAULT_ACCOUNT_TIMEZONE } from "./account-policy";

export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("emailVerified").default(false).notNull(),
    image: text("image"),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    role: text("role").notNull(),
    timezone: text("timezone").default(DEFAULT_ACCOUNT_TIMEZONE).notNull(),
  },
  (table) => [
    check(
      "user_role_check",
      sql`${table.role} in ('participant', 'program-manager')`
    ),
  ]
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("session_userId_idx").on(table.userId),
    index("session_expiry_idx").on(table.expiresAt),
  ]
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: timestamp("accessTokenExpiresAt", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refreshTokenExpiresAt", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)]
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expiresAt", { withTimezone: true }).notNull(),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)]
);

export const rateLimit = pgTable("rateLimit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("lastRequest", { mode: "number" }).notNull(),
});

export const activityTemplate = pgTable(
  "activity_template",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").default("").notNull(),
    unit: text("unit", { enum: MEASUREMENT_UNITS }).notNull(),
    entryMinimum: integer("entry_minimum").notNull(),
    entryMaximum: integer("entry_maximum").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    version: integer("version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    check(
      "activity_template_name_nonempty",
      sql`char_length(btrim(${table.name})) between 1 and ${sql.raw(String(TEMPLATE_NAME_MAX_LENGTH))}`
    ),
    check(
      "activity_template_description_length",
      sql`char_length(${table.description}) <= ${sql.raw(String(TEMPLATE_DESCRIPTION_MAX_LENGTH))}`
    ),
    check(
      "activity_template_unit_check",
      sql`${table.unit} in (${sql.raw(
        MEASUREMENT_UNITS.map((unit) => `'${unit}'`).join(", ")
      )})`
    ),
    check(
      "activity_template_bounds_check",
      sql`${table.entryMinimum} >= 1 and ${table.entryMinimum} <= ${table.entryMaximum} and (${sql.join(
        MEASUREMENT_UNITS.map(
          (unit) =>
            sql`(${table.unit} = ${sql.raw(`'${unit}'`)} and ${table.entryMaximum} <= ${sql.raw(String(MEASUREMENT_CEILINGS[unit]))})`
        ),
        sql` or `
      )})`
    ),
    check("activity_template_version_positive", sql`${table.version} >= 1`),
    index("activity_template_active_name_idx").on(table.archivedAt, table.name),
  ]
);

export const habit = pgTable(
  "habit",
  {
    id: text("id").primaryKey(),
    participantId: text("participant_id")
      .notNull()
      .references(() => user.id),
    templateId: text("template_id")
      .notNull()
      .references(() => activityTemplate.id),
    startDate: date("start_date").notNull(),
    // Exclusive end: an archive beginning tomorrow still leaves today's Habit active.
    archivedFrom: date("archived_from"),
    reminderTime: text("reminder_time"),
    version: integer("version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "habit_tracking_period_check",
      sql`${table.archivedFrom} is null or ${table.archivedFrom} > ${table.startDate}`
    ),
    check(
      "habit_reminder_time_check",
      sql`${table.reminderTime} is null or ${table.reminderTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`
    ),
    check("habit_version_positive", sql`${table.version} >= 1`),
    index("habit_participant_idx").on(table.participantId),
    index("habit_template_idx").on(table.templateId),
  ]
);

export const goalRevision = pgTable(
  "goal_revision",
  {
    id: text("id").primaryKey(),
    habitId: text("habit_id")
      .notNull()
      .references(() => habit.id, { onDelete: "cascade" }),
    effectiveFrom: date("effective_from").notNull(),
    dailyTarget: integer("daily_target").notNull(),
    // Seven bits, Monday first; 127 represents every day.
    weekdayMask: integer("weekday_mask").notNull(),
  },
  (table) => [
    unique("goal_revision_habit_date_unique").on(
      table.habitId,
      table.effectiveFrom
    ),
    check(
      "goal_revision_target_check",
      sql`${table.dailyTarget} between 1 and 1000000`
    ),
    check(
      "goal_revision_weekdays_check",
      sql`${table.weekdayMask} between 1 and 127`
    ),
  ]
);

export const activityEntry = pgTable(
  "activity_entry",
  {
    id: text("id").primaryKey(),
    habitId: text("habit_id")
      .notNull()
      .references(() => habit.id, { onDelete: "cascade" }),
    activityDate: date("activity_date").notNull(),
    amount: integer("amount").notNull(),
    version: integer("version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    check(
      "activity_entry_amount_check",
      sql`${table.amount} between 1 and ${sql.raw(String(MEASUREMENT_CEILINGS.counts))}`
    ),
    check("activity_entry_version_positive", sql`${table.version} >= 1`),
    index("activity_entry_habit_date_idx").on(
      table.habitId,
      table.activityDate,
      table.createdAt,
      table.id
    ),
  ]
);

export const mutationReceipt = pgTable(
  "mutation_receipt",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull(),
    operation: text("operation").notNull(),
    payloadFingerprint: text("payload_fingerprint").notNull(),
    // Retain receipts if the referenced entry is later deleted in history corrections.
    resourceId: text("resource_id").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("mutation_receipt_actor_key_unique").on(
      table.actorId,
      table.requestKey
    ),
    check(
      "mutation_receipt_request_key_nonempty",
      sql`char_length(btrim(${table.requestKey})) between 1 and 128`
    ),
    check(
      "mutation_receipt_operation_nonempty",
      sql`char_length(btrim(${table.operation})) between 1 and 64`
    ),
  ]
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));
