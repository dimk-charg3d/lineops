package core

import (
	"math"
	"sync"
)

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

type hungarianBuf struct {
	u    []float64
	v    []float64
	p    []int
	way  []int
	minv []float64
	used []bool
}

var hungarianPool = sync.Pool{
	New: func() any {
		return &hungarianBuf{
			u:    make([]float64, 256),
			v:    make([]float64, 512),
			p:    make([]int, 512),
			way:  make([]int, 512),
			minv: make([]float64, 512),
			used: make([]bool, 512),
		}
	},
}

func getHungarianBuf(n, m int) *hungarianBuf {
	b := hungarianPool.Get().(*hungarianBuf)
	if cap(b.u) < n+1 {
		b.u = make([]float64, (n+1)*2)
	}
	b.u = b.u[:n+1]

	if cap(b.v) < m+1 {
		alloc := (m + 1) * 2
		b.v = make([]float64, alloc)
		b.p = make([]int, alloc)
		b.way = make([]int, alloc)
		b.minv = make([]float64, alloc)
		b.used = make([]bool, alloc)
	}
	b.v = b.v[:m+1]
	b.p = b.p[:m+1]
	b.way = b.way[:m+1]
	b.minv = b.minv[:m+1]
	b.used = b.used[:m+1]

	for i := range b.u {
		b.u[i] = 0
	}
	for i := range b.v {
		b.v[i] = 0
		b.p[i] = 0
		b.way[i] = 0
		b.minv[i] = 0
		b.used[i] = false
	}
	return b
}

func putHungarianBuf(b *hungarianBuf) {
	hungarianPool.Put(b)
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
	return solveHungarian(rows, cols, at, func(r, c int) float64 { return cost[r][c] })
}

// HungarianMinCostFlat вариант с непрерывным одномерным срезом cost[i*cols + j]
// без промежуточных срезов и с минимальными аллокациями.
func HungarianMinCostFlat(cost []float64, rows, cols int) AssignmentResult {
	if rows == 0 || cols == 0 || len(cost) < rows*cols {
		a := make([]int, rows)
		for i := range a {
			a[i] = -1
		}
		return AssignmentResult{Assignment: a}
	}
	at := func(i, j int) float64 { return cost[i*cols+j] }
	return solveHungarian(rows, cols, at, func(r, c int) float64 { return cost[r*cols+c] })
}

func solveHungarian(rows, cols int, at func(i, j int) float64, rawCost func(r, c int) float64) AssignmentResult {
	// Находим минимальный элемент среди валидных значений для нормализации потенциалов (GO-03)
	minVal := 0.0
	for i := 0; i < rows; i++ {
		for j := 0; j < cols; j++ {
			v := at(i, j)
			if !math.IsNaN(v) && !math.IsInf(v, 0) && v < minVal {
				minVal = v
			}
		}
	}
	shift := 0.0
	if minVal < 0 {
		shift = -minVal
	}

	n, m := rows, cols
	transposed := false
	matrixAt := at
	if rows > cols {
		transposed = true
		matrixAt = func(i, j int) float64 { return at(j, i) }
		n, m = cols, rows
	}

	buf := getHungarianBuf(n, m)
	defer putHungarianBuf(buf)

	u, v := buf.u, buf.v
	p, way := buf.p, buf.way
	minv, used := buf.minv, buf.used

	for i := 1; i <= n; i++ {
		p[0] = i
		j0 := 0
		for j := 0; j <= m; j++ {
			minv[j], used[j] = bigCost, false
		}
		for {
			used[j0] = true
			i0, delta, j1 := p[j0], bigCost, -1
			for j := 1; j <= m; j++ {
				if used[j] {
					continue
				}
				if cur := matrixAt(i0-1, j-1) + shift - u[i0] - v[j]; cur < minv[j] {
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
			// Защита от NaN, Inf и отсутствия ребер (GO-01)
			if j1 == -1 || math.IsNaN(delta) || delta >= bigCost {
				break
			}
			j0 = j1
			if p[j0] == 0 {
				break
			}
		}
		if j0 > 0 && p[j0] == 0 {
			for j0 != 0 {
				j1 := way[j0]
				p[j0] = p[j1]
				j0 = j1
			}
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
		if transposed {
			r, c = c, r
		}
		cVal := rawCost(r, c)
		if cVal < InfCost {
			assignment[r] = c
			total += cVal
		}
	}
	if math.IsNaN(total) || math.IsInf(total, 0) {
		total = 0
	}
	return AssignmentResult{Assignment: assignment, TotalCost: total}
}
