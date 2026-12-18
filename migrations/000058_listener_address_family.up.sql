ALTER TABLE routes DROP CONSTRAINT routes_listener_ip_check;
ALTER TABLE routes ADD CONSTRAINT routes_listener_ip_check CHECK (
    CASE WHEN listener_ip IN ('*', 'ipv6-only', 'dual-stack') THEN true
         ELSE listener_ip = host(listener_ip::inet)
    END
);
