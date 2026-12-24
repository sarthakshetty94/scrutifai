# scrutifai-egress:v1. The only route out of every run network.
#
# Mounts:  /certs  deploy/host/certs, read-only (mitmproxy-ca.pem and mitmproxy-ca-cert.pem from scripts/make_proxy_ca.sh)
#          /logs   egress.jsonl, one line per request and per CONNECT (must be writable)
# Env:     GATEWAY_HOST        model gateway host, passed unfiltered and unlimited
#          PROXY_RATE_PER_MIN  requests per minute per client IP (default 600)
#          PROXY_HOSTS_PER_MIN new destination names per minute per client IP (default 300)
#          PROXY_IP_HOSTS_PER_MIN new bare IP destinations per minute per client IP (default 30)
#          PROXY_MAX_REQUEST_BYTES  request body limit (default 256 MiB)
#          UPSTREAM_PROXY      http://host:port, e.g. http://exit.example:3128. Set in production so traffic
#                              leaves from a separate IP. Unset, the proxy exits directly (development only).
#          UPSTREAM_PROXY_AUTH optional user:pass for UPSTREAM_PROXY
#          MALICIOUS_INDEX     malicious-packages index file (default /data/malicious-index.json), rebuilt daily
#                              by pkgcheck_refresh.py in the background (every 10 minutes while no valid index
#                              exists). Package downloads are refused until one loads. Other traffic never waits.
# Mounts also: /data  egress-data volume holding the index
FROM mitmproxy/mitmproxy:11.0.2

ENV MALICIOUS_INDEX=/data/malicious-index.json
COPY filter.py /opt/egress/filter.py
COPY pkgcheck.py /opt/egress/pkgcheck.py
COPY pkgcheck_refresh.py /opt/egress/pkgcheck_refresh.py
COPY <<'EOF' /opt/egress/run.sh
#!/bin/sh
set -e
mkdir -p /logs
if [ -n "$UPSTREAM_PROXY" ]; then
    if [ -n "$UPSTREAM_PROXY_AUTH" ]; then
        set -- --upstream-auth "$UPSTREAM_PROXY_AUTH" "$@"
    fi
    set -- --mode "upstream:$UPSTREAM_PROXY" "$@"
else
    echo "egress: UPSTREAM_PROXY is unset, traffic exits directly from this host (development only)" >&2
    set -- --mode regular "$@"
fi
# mitmproxy writes extra files (dhparam) into its confdir, so copy the CA out of the read-only mount.
conf=/home/mitmproxy/.mitmproxy
mkdir -p "$conf"
cp /certs/mitmproxy-ca.pem /certs/mitmproxy-ca-cert.pem "$conf/"
chown -R mitmproxy: "$conf" && chmod 600 "$conf/mitmproxy-ca.pem"
chown mitmproxy: /logs 2>/dev/null || true
# The filter refuses every flow it cannot log, so an unwritable log would block everything: fail at start.
if ! gosu mitmproxy sh -c 'touch /logs/egress.jsonl && test -w /logs/egress.jsonl'; then
    echo "egress: /logs/egress.jsonl is not writable by the mitmproxy user" >&2
    exit 1
fi
mkdir -p /data && chown mitmproxy: /data
# The malicious-packages refresh runs in the background, so mitmdump starts at once. Until a valid index exists,
# package downloads are refused (the filter re-reads the file when it changes) and the refresh retries every
# 10 minutes. With a valid index it runs daily.
valid_index() { gosu mitmproxy python3 /opt/egress/pkgcheck_refresh.py --check "$MALICIOUS_INDEX"; }
(
    while :; do
        if valid_index; then sleep 86400; fi
        gosu mitmproxy timeout 1800 python3 /opt/egress/pkgcheck_refresh.py "$MALICIOUS_INDEX" || true
        if ! valid_index; then
            echo "egress: no valid malicious-packages index, package downloads are refused; retrying in 10 minutes" >&2
            sleep 600
        fi
    done
) &
# rawtcp=false: a CONNECT tunnel carries HTTP only, never a raw TCP relay.
# stream_large_bodies: bodies above 16 MiB stream (the filter checks their first bytes) instead of buffering.
exec gosu mitmproxy mitmdump --listen-host 0.0.0.0 --listen-port 8080 --set confdir="$conf" --set rawtcp=false --set stream_large_bodies=16m -s /opt/egress/filter.py "$@"
EOF
RUN chmod 755 /opt/egress/run.sh

EXPOSE 8080
ENTRYPOINT ["/opt/egress/run.sh"]

# What the image says about itself. Without these lines it carries the labels of the image it is built on, and a
# registry files it under that project: GitHub's registry refuses the upload for it.
LABEL org.opencontainers.image.title="ScrutifAI network filter" \
      org.opencontainers.image.description="The proxy that all traffic of a ScrutifAI computer leaves through. Built on mitmproxy (MIT)." \
      org.opencontainers.image.source="https://github.com/scrutifai/scrutifai" \
      org.opencontainers.image.url="https://scrutifai.com" \
      org.opencontainers.image.licenses="AGPL-3.0-only AND MIT" \
      org.opencontainers.image.version="" \
      org.opencontainers.image.revision="" \
      org.opencontainers.image.created=""
