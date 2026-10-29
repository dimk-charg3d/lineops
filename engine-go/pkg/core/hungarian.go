package core

import "math"

const (
	// InfCost сторож для недопустимых пар
	InfCost = 1e6
	// bigCost бесконечность для потенциалов
	bigCost = 1e12
)

// AssignmentResult результат венгерского алгоритма
type AssignmentResult struct {
	Assignment []int   `json:"assignment"` // Assignment[i] — столбец строки i, −1 если нет
	TotalCost  float64 `json:"totalCost"`  // сумма по допустимым парам
}

// HungarianMinCost назначение минимальной стоимости (Кун — Манкрес с потенциалами).
// Прямоугольная матрица решается без дополнения до квадрата: строк n ≤ столбцов m —
// O(n²·m); строк больше — решается транспонированная. Пары со стоимостью ≥ InfCost
// в ответ не попадают.
func HungarianMinCost(cost [][]float64) AssignmentResult {
	rows := len(cost)
	if rows == 0 || len(cost[0]) == 0 {
		a := make([]int, rows)
		for i := range a {
			a[i] = -1
		}
		return AssignmentResult{Assignment: a}
	}
	cols := len(cost[0])
	at := func(i, j int) float64 { return cost[i][j] }
	n, m := rows, cols
	if rows > cols {
		at = func(i, j int) float64 { return cost[j][i] }
		n, m = cols, rows
	}

	// Потенциалы и паросочетание в 1-индексации: p[j] — строка столбца j
	u := make([]float64, n+1)
	v := make([]float64, m+1)
	p := make([]int, m+1)
	way := make([]int, m+1)
	minv := make([]float64, m+1)
	used := make([]bool, m+1)
	for i := 1; i <= n; i++ {
		p[0] = i
		j0 := 0
		for j := range minv {
			minv[j], used[j] = bigCost, false
		}
		for {
			used[j0] = true
			i0, delta, j1 := p[j0], bigCost, -1
			for j := 1; j <= m; j++ {
				if used[j] {
					continue
				}
				if cur := at(i0-1, j-1) - u[i0] - v[j]; cur < minv[j] {
					minv[j], way[j] = cur, j0
				}
				if minv[j] < delta {
					delta, j1 = minv[j], j
				}
			}
			for j := 0; j <= m; j++ {
				if used[j] {
					u[p[j]] += delta
					v[j] -= delta
				} else {
					minv[j] -= delta
				}
			}
			j0 = j1
			if p[j0] == 0 {
				break
			}
		}
		for j0 != 0 {
			j1 := way[j0]
			p[j0] = p[j1]
			j0 = j1
		}
	}

	assignment := make([]int, rows)
	for i := range assignment {
		assignment[i] = -1
	}
	total := 0.0
	for j := 1; j <= m; j++ {
		if p[j] == 0 {
			continue
		}
		r, c := p[j]-1, j-1
		if rows > cols {
			r, c = c, r
		}
		if cost[r][c] < InfCost {
			assignment[r] = c
			total += cost[r][c]
		}
	}
	if math.IsNaN(total) || math.IsInf(total, 0) {
		total = 0
	}
	return AssignmentResult{Assignment: assignment, TotalCost: total}
}
