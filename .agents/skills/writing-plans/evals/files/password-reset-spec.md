# Password reset by email (approved)

## Requirements

1. A user can request a reset link by entering their email address.
2. The response is the same whether or not the address has an account.
3. A link expires after 30 minutes and works once.
4. A successful reset ends all other sessions for that user.

## Stack

Express, PostgreSQL, Jest. The code lives in src/auth/.
