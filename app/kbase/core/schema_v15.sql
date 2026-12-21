CREATE EXTENSION IF NOT EXISTS vector;

-- Published embeddings and durable checkpoints previously store little-endian
-- IEEE-754 float32 bytes. Decode the exact values without another model call.
CREATE FUNCTION kbase_vector_from_bytes(raw BYTEA, dimension INTEGER)
RETURNS vector
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
    result vector;
BEGIN
    IF dimension < 1 OR dimension > 16000 OR octet_length(raw) <> dimension * 4 THEN
        RAISE EXCEPTION 'invalid KBase embedding dimension or byte length';
    END IF;
    SELECT array_agg(
        ((CASE WHEN bits & 2147483648 <> 0 THEN -1.0::DOUBLE PRECISION ELSE 1.0 END) *
            CASE WHEN exponent = 0 THEN
                (bits & 8388607)::DOUBLE PRECISION * power(2.0::DOUBLE PRECISION, -149)
            WHEN exponent = 255 THEN 'NaN'::DOUBLE PRECISION
            ELSE (1.0::DOUBLE PRECISION + (bits & 8388607)::DOUBLE PRECISION / 8388608.0)
                * power(2.0::DOUBLE PRECISION, exponent - 127)
            END)::REAL ORDER BY i
    )::vector INTO result
    FROM (
        SELECT i, bits, ((bits >> 23) & 255)::INTEGER AS exponent
        FROM (
            SELECT i,
                get_byte(raw, i*4)::BIGINT |
                (get_byte(raw, i*4+1)::BIGINT << 8) |
                (get_byte(raw, i*4+2)::BIGINT << 16) |
                (get_byte(raw, i*4+3)::BIGINT << 24) AS bits
            FROM generate_series(0, dimension-1) AS i
        ) packed
    ) decoded;
    RETURN result;
END;
$$;

ALTER TABLE chunks ALTER COLUMN embedding TYPE vector
    USING kbase_vector_from_bytes(embedding, embedding_dim);
ALTER TABLE chunks ADD CONSTRAINT chunks_embedding_dimension_check
    CHECK (vector_dims(embedding) = embedding_dim);
