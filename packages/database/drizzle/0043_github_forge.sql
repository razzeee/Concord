ALTER TABLE "git_forge_connections"
  DROP CONSTRAINT "git_forge_connection_provider_valid",
  ADD CONSTRAINT "git_forge_connection_provider_valid"
    CHECK ("provider" in ('forgejo', 'gitlab', 'github'));
