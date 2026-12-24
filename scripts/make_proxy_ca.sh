#!/usr/bin/env bash
# Create the egress proxy's CA (once) and copy its public cert into the desktop image build context.
#   deploy/host/certs/mitmproxy-ca.pem       private key + cert (mitmproxy confdir, mounted into scrutifai-egress)
#   deploy/host/certs/mitmproxy-ca-cert.pem  public cert
#   images/linux-desktop-v1/proxy-ca.crt     public cert, trusted by the desktop image at build time
# An existing CA is kept: a new one would break every desktop image built against the old one.
set -euo pipefail
export MSYS2_ARG_CONV_EXCL="/CN="  # Git Bash would rewrite the -subj value as a Windows path

root="$(cd "$(dirname "$0")/.." && pwd)"
certs="$root/deploy/host/certs"
mkdir -p "$certs"

if [ ! -s "$certs/mitmproxy-ca.pem" ] || [ ! -s "$certs/mitmproxy-ca-cert.pem" ]; then
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 \
        -subj "/CN=ScrutifAI Egress CA/O=ScrutifAI" \
        -addext "basicConstraints=critical,CA:TRUE" \
        -addext "keyUsage=critical,keyCertSign,cRLSign" \
        -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
    cat "$tmp/key.pem" "$tmp/cert.pem" > "$certs/mitmproxy-ca.pem"
    cp "$tmp/cert.pem" "$certs/mitmproxy-ca-cert.pem"
    chmod 600 "$certs/mitmproxy-ca.pem" 2>/dev/null || true
    echo "created CA in $certs"
else
    echo "kept existing CA in $certs"
fi

cp "$certs/mitmproxy-ca-cert.pem" "$root/images/linux-desktop-v1/proxy-ca.crt"
openssl x509 -in "$root/images/linux-desktop-v1/proxy-ca.crt" -noout -subject -enddate
