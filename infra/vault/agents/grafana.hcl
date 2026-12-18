vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type      = "approle"

    config = {
      role_id_file_path = "/vault/approle-grafana/role_id"
      secret_id_file_path = "/vault/approle-grafana/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
    contents     = "{{ with secret \"secret/data/grafana\" }}{{ .Data.data.GRAFANA_ADMIN_PASSWORD }}{{ end }}"
    destination = "/tmpfs/admin_password"
    perms       = "0400"
}
