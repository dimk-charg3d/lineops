package core

// WeatherProfile скорости на перроне и замедление работ — таблица WEATHER_PROFILES из
// src/core/weather.ts. Час суток (ночные скорости TS-ядра) здесь не учитывается.
type WeatherProfile struct {
	PedestrianKmH    float64
	VehicleKmH       float64
	TunnelVehicleKmH float64
	WorkFactor       float64
}

// WeatherProfiles профили по режимам погоды
var WeatherProfiles = map[WeatherMode]WeatherProfile{
	WeatherClear:    {4.5, 20, 40, 1.0},
	WeatherRain:     {4.2, 17, 35, 1.1},
	WeatherBlizzard: {3.5, 12, 25, 1.3},
	WeatherIce:      {3.0, 10, 20, 1.2},
	WeatherFog:      {4.3, 10, 25, 1.0},
}

// ProfileFor профиль погоды; неизвестный режим — ясно
func ProfileFor(w WeatherMode) WeatherProfile {
	if p, ok := WeatherProfiles[w]; ok {
		return p
	}
	return WeatherProfiles[WeatherClear]
}

// ValidWeather известен ли режим погоды
func ValidWeather(w WeatherMode) bool {
	_, ok := WeatherProfiles[w]
	return ok
}
