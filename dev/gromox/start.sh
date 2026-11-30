#!/bin/bash
# Configure and start Gromox for development: EWS on 10443, IMAP on 2993.
# Idempotent: the database schema, certificate, domain and users are created
# only when missing.
set -euo pipefail

: "${MYSQL_HOST:=gromox-db}" "${MYSQL_USER:=grommunio}" "${MYSQL_PASS:?}" "${MYSQL_DB:=grommunio}"
: "${FQDN:=exchange.example.net}" "${DOMAIN:=example.net}"
# "user:password" pairs, space separated.
: "${GROMOX_USERS:=}"

log() { echo "[gromox-dev] $*"; }

install -d -o gromox -g gromox /run/gromox /var/lib/gromox
install -d /etc/gromox/tls

cat > /etc/gromox/mysql_adaptor.cfg <<EOF
mysql_host=${MYSQL_HOST}
mysql_username=${MYSQL_USER}
mysql_password=${MYSQL_PASS}
mysql_dbname=${MYSQL_DB}
schema_upgrade=autoupdate
EOF

for i in $(seq 1 60); do
  mariadb -h "$MYSQL_HOST" -u "$MYSQL_USER" -p"$MYSQL_PASS" -e 'SELECT 1' "$MYSQL_DB" >/dev/null 2>&1 && break
  sleep 1
done
TABLES=$(mariadb -h "$MYSQL_HOST" -u "$MYSQL_USER" -p"$MYSQL_PASS" -N -s -e \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='${MYSQL_DB}'")
if [ "$TABLES" = "0" ]; then
  log "creating the database schema"
  gromox-dbop -C
fi

if [ ! -s /etc/gromox/tls/cert.pem ]; then
  log "creating a self-signed certificate for ${FQDN}"
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=${FQDN}" \
    -addext "subjectAltName=DNS:${FQDN},DNS:autodiscover.${DOMAIN},IP:127.0.0.1" \
    -keyout /etc/gromox/tls/key.pem -out /etc/gromox/tls/cert.pem 2>/dev/null
fi
chown -R gromox:gromox /etc/gromox/tls

# Mail sent from EWS goes to the local delivery queue: development only, so
# nothing leaves the container.
cat > /etc/gromox/gromox.cfg <<EOF
http_listen=[::]:10080
http_listen_tls=[::]:10443
imap_listen=[::]:2143
imap_listen_tls=[::]:2993
lda_listen=[::]:24
outgoing_smtp_url=smtp://[::1]:24
EOF
cat > /etc/gromox/http.cfg <<EOF
host_id=${FQDN}
default_domain=${DOMAIN}
http_support_ssl=true
http_certificate_path=/etc/gromox/tls/cert.pem
http_private_key_path=/etc/gromox/tls/key.pem
tls_min_proto=tls1.2
EOF
cat > /etc/gromox/imap.cfg <<EOF
default_domain=${DOMAIN}
imap_support_starttls=true
imap_certificate_path=/etc/gromox/tls/cert.pem
imap_private_key_path=/etc/gromox/tls/key.pem
EOF
for svc in midb zcore delivery smtp; do echo "default_domain=${DOMAIN}" > /etc/gromox/${svc}.cfg; done

install -d -o grommunio -g grommunio /etc/grommunio-admin-api/conf.d
cat > /etc/grommunio-admin-api/conf.d/database.yaml <<EOF
DB:
  host: '${MYSQL_HOST}'
  user: '${MYSQL_USER}'
  pass: '${MYSQL_PASS}'
  database: '${MYSQL_DB}'
EOF

# Each daemon is restarted if it stops, as systemd would.
supervise() {
  while true; do
    /usr/libexec/gromox/$1 || log "$1 stopped ($?); restarting"
    sleep 1
  done
}
log "starting the daemons"
for daemon in event midb zcore delivery-queue delivery http imap; do
  supervise "$daemon" &
done

for i in $(seq 1 60); do
  (exec 3<>/dev/tcp/127.0.0.1/10443) 2>/dev/null && break
  sleep 1
done

if ! grommunio-admin domain query 2>/dev/null | grep -q "${DOMAIN}"; then
  log "creating the domain ${DOMAIN}"
  grommunio-admin domain create -u 100 "${DOMAIN}" || log "domain creation failed"
fi
for pair in ${GROMOX_USERS}; do
  user="${pair%%:*}@${DOMAIN}"
  pass="${pair#*:}"
  if ! grommunio-admin user query 2>/dev/null | grep -q " ${user} "; then
    log "creating ${user}"
    grommunio-admin user create --pop3-imap yes --smtp yes "${user}" || log "creating ${user} failed"
  fi
  grommunio-admin passwd --password "${pass}" "${user}" >/dev/null || log "password for ${user} failed"
done
log "ready: EWS https://${FQDN}:10443/EWS/Exchange.asmx"

wait
