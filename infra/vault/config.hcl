ui = false
cluster_addr = "https://vault:8201"
api_addr = "https://vault:8200"
disable_mlock = true

storage "raft" {
	path = "/vault/file"
	node_id = "vault"
}

listener "tcp" {
	address = "0.0.0.0:8200"
	tls_disable = false
	tls_min_version= "tls13"
	tls_cert_file = "/vault/cert-tls/vault.crt"
	tls_key_file = "/vault/key-tls/vault.key"
}
