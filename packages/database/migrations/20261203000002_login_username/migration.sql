ALTER TABLE "users" ADD COLUMN "username" VARCHAR(40);
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");
ALTER TABLE "users" ADD CONSTRAINT "users_username_format" CHECK ("username" ~ '^[a-z0-9][a-z0-9_-]{2,39}$');
