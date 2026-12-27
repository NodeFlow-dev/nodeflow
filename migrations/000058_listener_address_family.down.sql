-- Choose legacy bind addresses explicitly before downgrading. Converting an
-- IPv6-only listener to :: could expose it on IPv4 depending on host defaults.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM routes WHERE listener_ip IN ('ipv6-only', 'dual-stack')) THEN
        RAISE EXCEPTION 'Choose legacy listener addresses before downgrading migration 000058';
    END IF;
END $$;
ALTER TABLE routes DROP CONSTRAINT routes_listener_ip_check;
ALTER TABLE routes ADD CONSTRAINT routes_listener_ip_check CHECK (
    CASE WHEN listener_ip = '*' THEN true
         ELSE listener_ip = host(listener_ip::inet)
    END
);
