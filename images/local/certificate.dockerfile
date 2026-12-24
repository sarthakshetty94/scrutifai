# This PC's own proxy certificate, public part only (proxy-ca.crt in the build folder). The private key never
# enters an image: a file that holds one stops the build here.
#   system store        curl, git, Python, and Java when a pack installs it (update-ca-certificates)
#   Chromium            the certificate database in the home skeleton (certutil)
#   Node                NODE_EXTRA_CA_CERTS
#   Firefox             its pack's policy file names the same path
USER root
COPY proxy-ca.crt /usr/local/share/ca-certificates/scrutifai-egress.crt
RUN ! grep -q "PRIVATE KEY" /usr/local/share/ca-certificates/scrutifai-egress.crt \
    && openssl x509 -in /usr/local/share/ca-certificates/scrutifai-egress.crt -noout \
    && chmod 644 /usr/local/share/ca-certificates/scrutifai-egress.crt \
    && update-ca-certificates \
    && certutil -d sql:/opt/desk/home-skel/.pki/nssdb -A -t "C,," -n scrutifai-egress \
        -i /usr/local/share/ca-certificates/scrutifai-egress.crt \
    && certutil -d sql:/opt/desk/home-skel/.pki/nssdb -L -n scrutifai-egress > /dev/null \
    && chmod -R a+rX /opt/desk/home-skel/.pki
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/scrutifai-egress.crt
