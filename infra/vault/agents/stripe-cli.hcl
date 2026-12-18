vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type = "approle"
    config = {
      role_id_file_path                   = "/vault/approle-stripe-cli/role_id"
      secret_id_file_path                 = "/vault/approle-stripe-cli/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
  contents    = "{{ with secret \"secret/data/stripe\" }}{{ .Data.data.STRIPE_SECRET_KEY }}{{ end }}"
  destination = "/tmpfs/stripe_api_key"
  perms       = "0400"
}
