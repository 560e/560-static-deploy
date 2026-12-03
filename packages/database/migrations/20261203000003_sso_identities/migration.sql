CREATE TABLE "sso_identities" (
    "identityHash" VARCHAR(64) NOT NULL,
    "issuer" VARCHAR(255) NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sso_identities_pkey" PRIMARY KEY ("identityHash"),
    CONSTRAINT "sso_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "sso_identities_userId_issuer_key" ON "sso_identities"("userId", "issuer");
