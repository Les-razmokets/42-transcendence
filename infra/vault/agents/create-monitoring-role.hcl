vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type      = "approle"

    config = {
      role_id_file_path = "/vault/approle-create-monitoring-role/role_id"
      secret_id_file_path = "/vault/approle-create-monitoring-role/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
    contents     = "{{ with secret \"secret/data/db\" }}{{ .Data.data.POSTGRES_PASSWORD }}{{ end }}"
    destination = "/tmpfs/db_password"
    perms       = "0400"
}

template {
    contents     = "{{ with secret \"secret/data/metrics-db\" }}{{ .Data.data.METRICS_DB_PASSWORD }}{{ end }}"
    destination = "/tmpfs/metrics_db_password"
    perms       = "0400"
}
