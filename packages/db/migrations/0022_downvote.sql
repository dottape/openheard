CREATE TABLE `downvote` (
  `post_id` integer NOT NULL REFERENCES `post`(`id`) ON DELETE cascade,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE cascade,
  `created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
  PRIMARY KEY (`post_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX `downvote_user_idx` ON `downvote` (`user_id`);
