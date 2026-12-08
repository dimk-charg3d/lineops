package httpapi

import "os"

// RuntimeConfig is the deployment-time configuration that used to be read from
// process.env in server/index.mjs. It is passed through Deps so tests can set
// it explicitly instead of mutating the environment.
type RuntimeConfig struct {
	// OpenStand is the test stand: accounts log in without a password and
	// registration creates a dispatcher room without a room code or PIN.
	OpenStand bool
	// Registration enables POST /api/register; false returns 403
	// registration_closed (LINEOPS_REGISTRATION=0).
	Registration bool
	// Docs serves GET /api/docs and GET /api/openapi.json; false returns 404
	// (LINEOPS_DOCS=0).
	Docs bool
	// Version is reported by /api/health; "dev" when unset.
	Version string
	// BuiltAt is the image build timestamp; empty means unknown.
	BuiltAt string
	// MaxRooms is the cap on simultaneous open shifts (default 5).
	MaxRooms int
}

// DefaultMaxRooms mirrors server/rooms.mjs (maxRooms = 5).
const DefaultMaxRooms = 5

// RuntimeFromEnv reads the exact variables documented in server/index.mjs.
// Registration and docs default to on; only the literal "0" turns them off.
func RuntimeFromEnv() RuntimeConfig {
	cfg := RuntimeConfig{
		OpenStand:    os.Getenv("LINEOPS_OPEN_STAND") == "1",
		Registration: os.Getenv("LINEOPS_REGISTRATION") != "0",
		Docs:         os.Getenv("LINEOPS_DOCS") != "0",
		Version:      os.Getenv("LINEOPS_VERSION"),
		BuiltAt:      os.Getenv("LINEOPS_BUILT_AT"),
		MaxRooms:     DefaultMaxRooms,
	}
	if cfg.Version == "" {
		cfg.Version = "dev"
	}
	return cfg
}
