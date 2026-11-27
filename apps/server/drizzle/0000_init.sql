CREATE TABLE `alert_snoozes` (
	`user_id` integer NOT NULL,
	`snooze_date` text NOT NULL,
	PRIMARY KEY(`user_id`, `snooze_date`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`user_id` integer,
	`username` text,
	`role` text,
	`session_id` text,
	`action` text NOT NULL,
	`object_type` text,
	`object_id` text,
	`object_name` text,
	`detail` text,
	`success` integer DEFAULT true NOT NULL,
	`request_id` text,
	`ip` text
);
--> statement-breakpoint
CREATE INDEX `audit_events_at` ON `audit_events` (`at`);--> statement-breakpoint
CREATE INDEX `audit_events_user_at` ON `audit_events` (`user_id`,`at`);--> statement-breakpoint
CREATE INDEX `audit_events_action_at` ON `audit_events` (`action`,`at`);--> statement-breakpoint
CREATE TABLE `case_notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`case_id` integer NOT NULL,
	`author_user_id` integer,
	`author_name` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `conflict_cases`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `case_notes_case` ON `case_notes` (`case_id`);--> statement-breakpoint
CREATE TABLE `claims` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`salesperson_id` integer NOT NULL,
	`reported_on` text NOT NULL,
	`entered_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL,
	`status` text NOT NULL,
	`budget_amount` integer,
	`budget_note` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`case_id` integer,
	`created_by_user_id` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`salesperson_id`) REFERENCES `salespersons`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`case_id`) REFERENCES `conflict_cases`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `claims_customer` ON `claims` (`customer_id`);--> statement-breakpoint
CREATE INDEX `claims_salesperson` ON `claims` (`salesperson_id`);--> statement-breakpoint
CREATE INDEX `claims_case` ON `claims` (`case_id`);--> statement-breakpoint
CREATE TABLE `conflict_cases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`customer_id` integer NOT NULL,
	`other_customer_id` integer,
	`decision` text,
	`awarded_salesperson_id` integer,
	`internal_note` text DEFAULT '' NOT NULL,
	`public_note` text DEFAULT '' NOT NULL,
	`opened_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`decided_by_user_id` integer,
	`decided_at` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`other_customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`awarded_salesperson_id`) REFERENCES `salespersons`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `conflict_cases_status` ON `conflict_cases` (`status`);--> statement-breakpoint
CREATE INDEX `conflict_cases_customer` ON `conflict_cases` (`customer_id`);--> statement-breakpoint
CREATE TABLE `customer_aliases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`alias` text NOT NULL,
	`alias_norm` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `customer_aliases_norm` ON `customer_aliases` (`alias_norm`);--> statement-breakpoint
CREATE INDEX `customer_aliases_customer` ON `customer_aliases` (`customer_id`);--> statement-breakpoint
CREATE TABLE `customers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`name_norm` text NOT NULL,
	`owner_salesperson_id` integer NOT NULL,
	`first_reported_on` text NOT NULL,
	`budget_amount` integer,
	`budget_note` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`current_status_key` text,
	`last_activity_on` text,
	`threshold_weeks` integer,
	`created_by_user_id` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`owner_salesperson_id`) REFERENCES `salespersons`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`current_status_key`) REFERENCES `followup_statuses`(`key`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `customers_name_norm_active` ON `customers` (`name_norm`) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX `customers_owner` ON `customers` (`owner_salesperson_id`);--> statement-breakpoint
CREATE TABLE `distinct_pairs` (
	`customer_a_id` integer NOT NULL,
	`customer_b_id` integer NOT NULL,
	`case_id` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`customer_a_id`, `customer_b_id`),
	FOREIGN KEY (`customer_a_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`customer_b_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`case_id`) REFERENCES `conflict_cases`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "distinct_pairs_ordered" CHECK(customer_a_id < customer_b_id)
);
--> statement-breakpoint
CREATE TABLE `followup_edits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`followup_id` integer NOT NULL,
	`field` text NOT NULL,
	`old_value` text,
	`new_value` text,
	`editor_user_id` integer,
	`editor_name` text NOT NULL,
	`edited_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`followup_id`) REFERENCES `followups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`editor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `followup_edits_followup` ON `followup_edits` (`followup_id`);--> statement-breakpoint
CREATE TABLE `followup_statuses` (
	`key` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`terminal` integer DEFAULT false NOT NULL,
	`default_threshold_weeks` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`builtin` integer DEFAULT false NOT NULL,
	`tone` text DEFAULT 'new' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `followup_statuses_label_unique` ON `followup_statuses` (`label`);--> statement-breakpoint
CREATE TABLE `followups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`customer_id` integer NOT NULL,
	`kind` text NOT NULL,
	`status_key` text,
	`note` text DEFAULT '' NOT NULL,
	`period_start` text NOT NULL,
	`period_type` text NOT NULL,
	`period_label` text DEFAULT '' NOT NULL,
	`source` text NOT NULL,
	`author_user_id` integer,
	`author_name` text DEFAULT '' NOT NULL,
	`imported_by_user_id` integer,
	`salesperson_id` integer NOT NULL,
	`edit_count` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`status_key`) REFERENCES `followup_statuses`(`key`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`imported_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`salesperson_id`) REFERENCES `salespersons`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `followups_customer_period` ON `followups` (`customer_id`,`period_start`);--> statement-breakpoint
CREATE UNIQUE INDEX `followups_weekly_import_once` ON `followups` (`customer_id`,`period_start`) WHERE source = 'weekly_import' and kind = 'activity';--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	`case_id` integer,
	`customer_id` integer,
	`body` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`read_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`case_id`) REFERENCES `conflict_cases`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `notifications_user` ON `notifications` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `salesperson_aliases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`alias` text NOT NULL,
	`salesperson_id` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`salesperson_id`) REFERENCES `salespersons`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `salesperson_aliases_alias_unique` ON `salesperson_aliases` (`alias`);--> statement-breakpoint
CREATE TABLE `salespersons` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `salespersons_name_unique` ON `salespersons` (`name`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	`last_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`revoked_at` text,
	`ip` text,
	`user_agent` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`username_norm` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`salesperson_id` integer,
	`must_change_password` integer DEFAULT true NOT NULL,
	`last_login_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`salesperson_id`) REFERENCES `salespersons`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "users_sales_need_salesperson" CHECK(role <> 'sales' or salesperson_id is not null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_active` ON `users` (`username_norm`) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `users_one_super_admin` ON `users` (`role`) WHERE role = 'super_admin' and deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `users_salesperson_active` ON `users` (`salesperson_id`) WHERE salesperson_id is not null and deleted_at is null;