# Set last: the steps above download through the normal network, a running computer only through its proxy.
ENV HTTP_PROXY=http://scrutifai-egress:8080 \
    HTTPS_PROXY=http://scrutifai-egress:8080 \
    http_proxy=http://scrutifai-egress:8080 \
    https_proxy=http://scrutifai-egress:8080 \
    NO_PROXY=localhost,127.0.0.1,::1 \
    no_proxy=localhost,127.0.0.1,::1
USER agent
WORKDIR /home/agent
