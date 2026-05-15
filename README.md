# InterChat
Chat For Private Messages
## README ##
InterChat

InterChat is an experimental messaging platform designed to run directly from a personal computer through the terminal. Its main purpose is to provide a private, minimalist, and self-hosted environment for communication and networking experiments without relying on traditional external services that log activity, store metadata, or quietly vacuum up user behavior like digital raccoons living behind billion-dollar infrastructures.

The server is started through terminal using:

node server.js

The project runs on Node.js and uses local HTTPS certificates (cert.pem and key.pem) to encrypt communication. Depending on the network configuration, administrators, routers, ISPs, or monitoring tools may still be able to detect traffic activity or identify that a server is running. Encryption protects content, not invisibility. Humanity keeps confusing those two things and then acts shocked when the WiFi admin knows someone is hosting “something suspicious” at 2 AM.

Dependencies
•Node.js
•Python
•SSL/TLS certificates
•ws
•https
•fs
•path

Example installation:

•npm install ws
Purpose

This project is intended for experimentation, learning, and development involving:

•Local/private communication
•Self-hosted servers
•HTTPS traffic
•WebSockets
•Networking concepts
•Collaborative development

If you would like to add features, improve systems, optimize security, or expand the project in any way, feel free to do so.

If you add anything interesting, # please tag me #. Thanks.
