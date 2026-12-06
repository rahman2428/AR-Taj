CREATE TABLE IF NOT EXISTS restaurant_orders (
  order_id VARCHAR(64) NOT NULL,
  transaction_id VARCHAR(128) NULL,
  gateway_order_id VARCHAR(128) NULL,
  gateway_payment_id VARCHAR(128) NULL,
  customer_token VARCHAR(80) NULL,
  total_inr DECIMAL(12, 2) NOT NULL,
  order_json JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (order_id),
  UNIQUE KEY uq_restaurant_orders_transaction_id (transaction_id),
  KEY idx_restaurant_orders_created_at (created_at),
  KEY idx_restaurant_orders_gateway_order_id (gateway_order_id),
  KEY idx_restaurant_orders_gateway_payment_id (gateway_payment_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_key VARCHAR(191) NOT NULL,
  order_id VARCHAR(64) NULL,
  transaction_id VARCHAR(128) NULL,
  gateway_order_id VARCHAR(128) NULL,
  gateway_payment_id VARCHAR(128) NULL,
  event_type VARCHAR(80) NOT NULL,
  status VARCHAR(40) NULL,
  amount_minor BIGINT UNSIGNED NULL,
  currency CHAR(3) NULL,
  payment_method VARCHAR(40) NULL,
  signature_verified TINYINT(1) NOT NULL DEFAULT 0,
  details_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_history_event_key (event_key),
  KEY idx_payment_history_order_id (order_id),
  KEY idx_payment_history_transaction_id (transaction_id),
  KEY idx_payment_history_gateway_order_id (gateway_order_id),
  KEY idx_payment_history_gateway_payment_id (gateway_payment_id),
  KEY idx_payment_history_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
