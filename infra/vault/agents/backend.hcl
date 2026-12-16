vault {
  address = "http://vault:8200"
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
export OAUTH_PENDING_SECRET="{{ .Data.data.OAUTH_PENDING_SECRET}}"
export FORTY_TWO_SECRET="{{ .Data.data.FORTY_TWO_SECRET}}"
export STRIPE_WEBHOOK_SECRET="{{ .Data.data.STRIPE_WEBHOOK_SECRET}}"
export STRIPE_SECRET_KEY="{{ .Data.data.STRIPE_SECRET_KEY}}"
{{ end }}
EOT
  destination = "/tmpfs/backend.env"
  perms       = "0400"
}
