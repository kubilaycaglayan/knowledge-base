-- Track creation time on OAuth authorizations so scheduled cleanup can prune
-- abandoned consent-pending rows whose token expiry timestamps are NULL.
ALTER TABLE oauth2_authorization
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX idx_oauth2_authorization_pending_created_at
    ON oauth2_authorization(created_at)
    WHERE state IS NOT NULL
      AND authorization_code_expires_at IS NULL
      AND access_token_expires_at IS NULL
      AND refresh_token_expires_at IS NULL;
