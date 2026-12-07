CREATE TABLE "user_avatars" (
    "userId" UUID NOT NULL,
    "bytes" BYTEA NOT NULL,
    "contentType" VARCHAR(32) NOT NULL,
    "revision" VARCHAR(64) NOT NULL,
    CONSTRAINT "user_avatars_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "user_avatars_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
