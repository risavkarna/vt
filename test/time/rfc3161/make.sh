#!/bin/sh
# Makes RFC 3161 tokens with `openssl ts` for the verifier's tests (ADR-0003, 2026-12-11).
# usage: make.sh <out dir> <hex sha-256 digest>
# Writes, for each of rsa and ec: <kind>.cert.der (the TSA certificate), <kind>.tsr (a whole
# TimeStampResp) and <kind>.tst (the token alone). Keys stay in the out dir and are throwaway.
set -eu
out=$1
digest=$2
cd "$out"
cat > tsa.cnf <<CNF
[ req ]
distinguished_name = dn
prompt = no
[ dn ]
CN = vt test TSA
[ ext ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,timeStamping
subjectKeyIdentifier = hash
[ tsa ]
default_tsa = tsa_config
[ tsa_config ]
dir = .
serial = ./serial
crypto_device = builtin
signer_digest = sha256
default_policy = 1.2.3.4.1
digests = sha256
accuracy = secs:1
ordering = no
tsa_name = no
ess_cert_id_chain = no
ess_cert_id_alg = sha256
CNF
for kind in rsa ec; do
  if [ "$kind" = rsa ]; then
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$kind.key" 2>/dev/null
  else
    openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$kind.key" 2>/dev/null
  fi
  openssl req -new -x509 -key "$kind.key" -days 36500 -config tsa.cnf -extensions ext \
    -out "$kind.cert.pem" 2>/dev/null
  openssl x509 -in "$kind.cert.pem" -outform DER -out "$kind.cert.der"
  echo 01 > serial
  openssl ts -query -digest "$digest" -sha256 -cert -out "$kind.tsq" 2>/dev/null
  openssl ts -reply -config tsa.cnf -queryfile "$kind.tsq" -signer "$kind.cert.pem" \
    -inkey "$kind.key" -out "$kind.tsr" 2>/dev/null
  openssl ts -reply -in "$kind.tsr" -token_out -out "$kind.tst" 2>/dev/null
  # openssl's own check, so the fixtures are known good before vt reads them.
  openssl ts -verify -in "$kind.tsr" -digest "$digest" -CAfile "$kind.cert.pem" >/dev/null 2>&1
done
