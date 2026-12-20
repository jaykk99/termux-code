```mermaid
sequenceDiagram
  participant User as user
  participant Server as server
  participant DB as database
  participant API as api
  participant UI as user interface

  User->>Server: login
  Server->>DB: authenticate
  DB->>Server: auth result
  Server->>User: auth response
  User->>Server: request data
  Server->>API: fetch data
  API->>DB: query data
  DB->>API: data result
  API->>Server: data response
  Server->>User: data
  User->>Server: update
  Server->>API: update request
  API->>DB: update
  DB->>API: update result
  API->>Server: update response
  Server->>User: update result

```