ui = true
cluster_addr = "http://vault:8201"
api_addr = "http://vault:8200"
disable_mlock = true

storage "raft" {
	path = "/vault/file"
	node_id = "vault"
}

listener "tcp" {
	address = "0.0.0.0:8200"
	tls_disable = true
	# tls_cert_file = /certs/cert-vault.crt
	# tls_key_file = /certs/cert-vault.key
}
