# Gromox (grommunio's Exchange-compatible server) for EWS development.
#
# Built from grommunio's Debian packages, which exist for arm64 as well as
# amd64; their published container image is amd64 only and spins under
# emulation on Apple silicon. Development only: fixed passwords, a
# self-signed certificate, no spam filter, mail delivered locally only.
FROM debian:trixie-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl \
      mariadb-client procps iproute2 python3-cryptography \
  && curl -fsSL https://download.grommunio.com/RPM-GPG-KEY-grommunio | gpg --dearmor -o /usr/share/keyrings/grommunio.gpg \
  && echo "deb [signed-by=/usr/share/keyrings/grommunio.gpg] https://download.grommunio.com/community/Debian_13 Debian_13 main" \
       > /etc/apt/sources.list.d/grommunio.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends gromox grommunio-admin-api \
  && rm -rf /var/lib/apt/lists/*

COPY start.sh /usr/local/bin/gromox-dev-start
RUN chmod +x /usr/local/bin/gromox-dev-start
EXPOSE 10443 2993
CMD ["/usr/local/bin/gromox-dev-start"]
