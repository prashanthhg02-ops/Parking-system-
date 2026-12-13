# Parkside Parking System

A small web-based parking manager with a local SQLite database. It includes a live occupancy dashboard, parking spot management, vehicle check-in/check-out, and a session history with hourly fee calculation.

## Requirements

- Node.js 22.5 or newer (uses Node's built-in `node:sqlite` module)

## Run

```powershell
npm start
```

Open [http://localhost:3000](http://localhost:3000). The system creates `parking.db` in the project directory on first run and seeds 24 spots across three sizes.

Set `PORT` to change the local web port, or set `PARKING_DB_PATH` to use a different SQLite file. The default server listens on `127.0.0.1` and does not require an external database server or npm packages.

## Parking rules

- Motorcycles fit in Compact, Standard, and Large spots.
- Cars fit in Standard and Large spots.
- Vans fit in Large spots.
- Parking is charged per started hour, with a one-hour minimum: motorcycle $2/hour, car $4/hour, van $6/hour.
