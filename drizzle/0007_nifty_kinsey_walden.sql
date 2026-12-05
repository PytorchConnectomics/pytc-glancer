CREATE TABLE `glance_galleries` (
	`glance_id` text PRIMARY KEY NOT NULL,
	`revision` text NOT NULL,
	`manifest` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`glance_id`) REFERENCES `glances`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `glance_gallery_sheets` (
	`glance_id` text NOT NULL,
	`class_id` text NOT NULL,
	`revision` text NOT NULL,
	`mime` text NOT NULL,
	`body` text NOT NULL,
	`bytes` integer NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`glance_id`, `class_id`),
	FOREIGN KEY (`glance_id`) REFERENCES `glances`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `glance_view_frames` (
	`glance_id` text PRIMARY KEY NOT NULL,
	`segmentation` text NOT NULL,
	`camera` text NOT NULL,
	`camera_hash` text NOT NULL,
	`stats` text NOT NULL,
	`report_updated_at` integer,
	`review_updated_at` integer,
	`glance_updated_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`glance_id`) REFERENCES `glances`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `glance_view_shots` (
	`glance_id` text NOT NULL,
	`view_id` text NOT NULL,
	`revision` text NOT NULL,
	`hash` text NOT NULL,
	`inputs` text NOT NULL,
	`missing_meshes` text,
	`mime` text NOT NULL,
	`body` text NOT NULL,
	`bytes` integer NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`glance_id`, `view_id`),
	FOREIGN KEY (`glance_id`) REFERENCES `glances`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `glance_views` (
	`id` text PRIMARY KEY NOT NULL,
	`glance_id` text NOT NULL,
	`name` text NOT NULL,
	`caption` text,
	`state` text NOT NULL,
	`author` text NOT NULL,
	`position` integer NOT NULL,
	`archived_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`glance_id`) REFERENCES `glances`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `studies` ADD `folder` text;