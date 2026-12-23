---
title: HTTP flows
owner: JSisques
sources:
  - src/http/problem-details.filter.ts
  - src/http/problem-details-validation.pipe.ts
verified: ece3709
status: current
---

# Flows

## An exception becomes a response

```mermaid
flowchart TB
    start["Exception"] --> http{"HTTP context?"}
    http -->|"No"| leave["Left to the transport"]
    http -->|"Yes"| sent{"Headers already sent?"}
    sent -->|"Yes"| nest["BaseExceptionFilter of NestJS"]
    sent -->|"No"| kind{"What was thrown?"}
    kind -->|"HttpException outside 400-599"| nest
    kind -->|"HttpException 400-599"| own["Its own status"]
    kind -->|"4xx error of the HTTP layer,<br/>such as the body parser"| own
    kind -->|"Exception of ddd-kit"| declared["Status declared for its code,<br/>else 500"]
    kind -->|"Anything else"| internal["500 INTERNAL_ERROR"]
    own --> reply["Reply with application/problem+json"]
    declared --> reply
    internal --> reply
    reply --> severe{"500 or more?"}
    severe -->|"Yes"| log["Log one error entry"]
    severe -->|"No"| done["No entry"]
```

- The reply is sent before the entry is written.
- The entry holds the exception, `code`, `status`, `method`, `path` without its query string and, when there is a context, `correlationId`.
- The [table of the README](../../../README.md#http) says which `code` and `detail` each case answers.

## A request fails validation

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant P as ProblemDetailsValidationPipe
    participant S as Schema of the parameter
    participant F as ProblemDetailsFilter
    participant H as Handler
    C->>P: Body, query or path parameter
    alt no schema on the decorator
        P->>H: The value, untouched
    else valid
        P->>S: validate
        S-->>P: Output
        P->>H: The output of the schema
    else issues
        P->>S: validate
        S-->>P: Every issue
        P->>F: InvalidRequestException
        F-->>C: 400 INVALID_REQUEST with errors
    end
```

Issues of the body carry a JSON `pointer`. Issues of the query and path carry the `parameter` name. When the decorator names a property (`@Body('address')`), the pointer starts at that property.

An error that the schema throws, instead of reporting it as an issue, is not a validation failure: it reaches the filter as it is.
