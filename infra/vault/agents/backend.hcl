vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type      = "approle"

    config = {
      role_id_file_path = "/vault/approle-backend/role_id"
      secret_id_file_path = "/vault/approle-backend/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
  contents = <<EOT
{{ with secret "secret/data/backend" }}
export JWT_SECRET="{{ .Data.data.JWT_SECRET }}"
export OAUTH_PENDING_SECRET="{{ .Data.data.OAUTH_PENDING_SECRET }}"
export FORTY_TWO_SECRET="{{ .Data.data.FORTY_TWO_SECRET }}"
export STRIPE_WEBHOOK_SECRET="{{ .Data.data.STRIPE_WEBHOOK_SECRET }}"
{{ end }}
{{ with secret "secret/data/stripe" }}
export STRIPE_SECRET_KEY="{{ .Data.data.STRIPE_SECRET_KEY }}"
{{ end }}
{{ with secret "secret/data/db" }}
export DATABASE_URL="postgresql://{{ env "POSTGRES_USER" }}:{{ .Data.data.POSTGRES_PASSWORD }}@db:5432/{{ env "POSTGRES_DB" }}"
{{ end }}
EOT
  destination = "/tmpfs/backend.env"
  perms       = "0400"
}
