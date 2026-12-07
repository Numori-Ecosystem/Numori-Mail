#!/bin/sh
# Test fixtures for the S/MIME tests, made with OpenSSL 3 as an independent
# implementation: a test PKI (root → intermediate → alice RSA, bob EC P-256),
# PKCS#12 files (modern and legacy), and messages OpenSSL signed and
# encrypted. Test material only: these keys protect nothing.
#
#   sh app/mail/smime/__tests__/fixtures/make.sh
set -e
cd "$(dirname "$0")"
rm -f ./*.pem ./*.key ./*.p12 ./*.eml ./*.srl ./*.csr
O=${OPENSSL:-openssl}
DAYS=36500
cat > /tmp/numori-smime.cnf <<'EOF'
[req]
distinguished_name=dn
[dn]
[ca]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
[inter]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
[alice]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=emailProtection
subjectAltName=email:alice@example.org
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
[bob]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyAgreement
extendedKeyUsage=emailProtection
subjectAltName=email:bob@example.org
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
[tls]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=email:carol@example.org
EOF
C=/tmp/numori-smime.cnf
q() { "$@" 2>/dev/null; }
q $O req -x509 -newkey rsa:2048 -nodes -keyout root.key -out root.pem -days $DAYS -subj "/CN=Numori Test Root" -config $C -extensions ca
q $O req -newkey rsa:2048 -nodes -keyout inter.key -out inter.csr -subj "/CN=Numori Test Intermediate" -config $C
q $O x509 -req -in inter.csr -CA root.pem -CAkey root.key -CAcreateserial -out inter.pem -days $DAYS -extfile $C -extensions inter
q $O req -newkey rsa:2048 -nodes -keyout alice.key -out alice.csr -subj "/CN=Alice Example/emailAddress=alice@example.org" -config $C
q $O x509 -req -in alice.csr -CA inter.pem -CAkey inter.key -CAcreateserial -out alice.pem -days $DAYS -extfile $C -extensions alice
q $O req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout bob.key -out bob.csr -subj "/CN=Bob Example" -config $C
q $O x509 -req -in bob.csr -CA inter.pem -CAkey inter.key -CAcreateserial -out bob.pem -days $DAYS -extfile $C -extensions bob
q $O req -newkey rsa:2048 -nodes -keyout carol.key -out carol.csr -subj "/CN=Carol Server" -config $C
q $O x509 -req -in carol.csr -CA inter.pem -CAkey inter.key -CAcreateserial -out carol.pem -days $DAYS -extfile $C -extensions tls
q $O req -x509 -newkey rsa:2048 -nodes -keyout self.key -out self.pem -days $DAYS -subj "/CN=Dave Self/emailAddress=dave@example.org" -config $C
$O pkcs12 -export -inkey alice.key -in alice.pem -certfile inter.pem -out alice.p12 -passout pass:alice-p12 -name Alice
$O pkcs12 -export -legacy -inkey alice.key -in alice.pem -certfile inter.pem -out alice-legacy.p12 -passout pass:alice-p12 -name Alice
$O pkcs12 -export -inkey bob.key -in bob.pem -certfile inter.pem -out bob.p12 -passout pass:bob-p12 -name Bob

head() { printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\n' "$1" "$2" "$3"; }
printf 'Content-Type: text/plain; charset=utf-8\r\n\r\nSigned by OpenSSL.\r\n' > body.txt
{ head 'Alice <alice@example.org>' 'bob@example.org' 'Signed'; $O cms -sign -in body.txt -signer alice.pem -inkey alice.key -certfile inter.pem -md sha256 -crlfeol; } > ossl-signed-alice.eml
{ head 'Bob <bob@example.org>' 'alice@example.org' 'Signed EC'; $O cms -sign -in body.txt -signer bob.pem -inkey bob.key -certfile inter.pem -md sha256 -crlfeol; } > ossl-signed-bob.eml
{ head 'Alice <alice@example.org>' 'bob@example.org' 'Opaque'; $O cms -sign -nodetach -in body.txt -signer alice.pem -inkey alice.key -certfile inter.pem -md sha256 -crlfeol; } > ossl-opaque-alice.eml
{ head 'Bob <bob@example.org>' 'alice@example.org' 'To Alice'; $O cms -encrypt -in body.txt -aes256 -crlfeol alice.pem; } > ossl-enc-alice.eml
{ head 'Bob <bob@example.org>' 'alice@example.org' 'To Alice 3DES'; $O cms -encrypt -in body.txt -des3 -crlfeol alice.pem; } > ossl-enc-alice-3des.eml
{ head 'Alice <alice@example.org>' 'bob@example.org' 'To Bob'; $O cms -encrypt -in body.txt -aes128 -crlfeol -recip bob.pem -keyopt ecdh_kdf_md:sha256; } > ossl-enc-bob.eml
$O cms -sign -in body.txt -signer bob.pem -inkey bob.key -certfile inter.pem -md sha256 -crlfeol > signed-inner.tmp
{ head 'Bob <bob@example.org>' 'alice@example.org' 'Signed and encrypted'; $O cms -encrypt -in signed-inner.tmp -aes256 -crlfeol alice.pem bob.pem; } > ossl-signed-enc.eml
rm -f ./*.csr ./*.srl body.txt signed-inner.tmp root.key inter.key carol.key
echo "fixtures written"
