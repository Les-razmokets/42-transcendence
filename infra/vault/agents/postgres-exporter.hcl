vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type      = "approle"

    config = {
      role_id_file_path = "/vault/approle-postgres-exporter/role_id"
      secret_id_file_path = "/vault/approle-postgres-exporter/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
    contents     = "{{ with secret \"secret/data/metrics-db\" }}{{ .Data.data.METRICS_DB_PASSWORD }}{{ end }}"
    destination = "/tmpfs/db_metrics_password"
    perms       = "0400"
}
