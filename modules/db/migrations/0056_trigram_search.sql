-- Product search finds a misspelled or pluralised word ("sneekers") when pg_trgm is installed. Installing it needs
-- a database that allows it (it is a trusted extension, so a database owner can); where it does not, the shop keeps
-- exact-word search and the migration goes on.
DO $$
BEGIN
	CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
	RAISE NOTICE 'pg_trgm is not available (%): product search matches exact words only', SQLERRM;
END
$$;
