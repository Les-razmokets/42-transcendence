vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type      = "approle"

    config = {
      role_id_file_path = "/vault/approle-backup/role_id"
      secret_id_file_path = "/vault/approle-backup/secret_id"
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
    contents     = "{{ with secret \"secret/data/backup\" }}{{ .Data.data.BACKUP_DB_PASSWORD }}{{ end }}"
    destination = "/tmpfs/backup_db_password"
    perms       = "0400"
}
