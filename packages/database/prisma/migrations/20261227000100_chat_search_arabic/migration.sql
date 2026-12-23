-- Chat search finds an Arabic word however it was written: alef with or without hamza, ta marbuta or ha, alef maqsura
-- or ya, with or without vowel marks and tatweel. The same rules as the global search (FOLD_FROM / FOLD_TO in
-- packages/search); the query is folded the same way. The expression of a generated column cannot be changed in
-- PostgreSQL 16, so the column is made again. Nothing is lost: it is computed from the text.
-- plan:expand-safe the column comes back in the same transaction with the same name and type; it holds no data of its own
ALTER TABLE "chat_messages" DROP COLUMN "search_vector";
ALTER TABLE "chat_messages" ADD COLUMN "search_vector" tsvector GENERATED ALWAYS AS (
  to_tsvector('simple'::regconfig,
    regexp_replace(
      translate("body_text", '/.@:-_أإآٱىة', '      اااايه'),
      '[ً-ٰٟـ]', '', 'g'))
) STORED;
