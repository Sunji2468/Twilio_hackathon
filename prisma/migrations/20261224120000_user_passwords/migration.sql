-- Sign-in for restaurant and organization users: a salted scrypt hash, never the password.
ALTER TABLE "rescuerelay_users" ADD COLUMN "password_hash" TEXT;
