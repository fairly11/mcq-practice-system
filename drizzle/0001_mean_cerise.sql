CREATE TABLE `attempt_rating_changes` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`attempt_id` text NOT NULL,
	`rating` text NOT NULL,
	`revision` integer NOT NULL,
	`changed_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`,`attempt_id`) REFERENCES `attempts`(`user_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "attempt_rating_changes_positive_revision" CHECK("attempt_rating_changes"."revision" > 0),
	CONSTRAINT "attempt_rating_changes_valid_rating" CHECK("attempt_rating_changes"."rating" IN ('◎', '⚪︎', '△', '×'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attempt_rating_changes_user_attempt_revision` ON `attempt_rating_changes` (`user_id`,`attempt_id`,`revision`);