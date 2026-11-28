CREATE TABLE `attempts` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`question_id` text NOT NULL,
	`rating` text NOT NULL,
	`occurred_at` text NOT NULL,
	`saved_at` text NOT NULL,
	`selected_answer` text,
	PRIMARY KEY(`user_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `attempts_user_question_time` ON `attempts` (`user_id`,`question_id`,`occurred_at`);