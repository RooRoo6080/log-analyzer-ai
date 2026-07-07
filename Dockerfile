FROM alpine:3.20

RUN apk add --no-cache \
    bash grep gawk sed coreutils findutils curl python3 \
 && adduser -D -u 10001 agent

COPY agent.py /app/agent.py
COPY config.json /app/config.json

USER agent
WORKDIR /app
ENTRYPOINT ["python3", "/app/agent.py"]
