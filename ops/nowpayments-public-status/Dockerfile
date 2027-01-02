FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node ops/nowpayments-public-status/probe.mjs /app/probe.mjs
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=3s --retries=12 CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","/app/probe.mjs"]
