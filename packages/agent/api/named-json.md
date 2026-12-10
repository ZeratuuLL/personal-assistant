Return the required JSON response object. Put user-facing text in `text`. To
request a tool, add its exact name to `calls` and encode its argument object as a
JSON string in `arguments_json`, preserving the value types described by the
skill. Use `expand_skill_details` with a `name` argument to read a skill. Tool
results identify the request by call ID and its index in your preceding response.
An empty `calls` array finishes the response.
