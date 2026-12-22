// Run from the patched core-geth root with NODELOC_GENESIS set to the
// absolute path of nodeloc-chain/genesis.json. This tests difficulty only.
package ethash_test

import (
	"encoding/json"
	"fmt"
	"math/big"
	"os"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/consensus/ethash"
	"github.com/ethereum/go-ethereum/core"
	"github.com/ethereum/go-ethereum/core/rawdb"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/params/types/coregeth"
)

func TestLWMAHeaderChainReplay(t *testing.T) {
	data, err := os.ReadFile(os.Getenv("NODELOC_GENESIS"))
	if err != nil {
		t.Fatal(err)
	}
	var genesis struct{ Config *coregeth.CoreGethChainConfig }
	if err := json.Unmarshal(data, &genesis); err != nil {
		t.Fatal(err)
	}

	// Real gaps and difficulties from NodeLoc #54966..55001, ending at
	// 0x871224cc904e549e003a7b489de7153c2891722f2c508eb3efeef5e484f57a76.
	// The first header is an anchor. Other fields are synthetic. No RPC,
	// seal verification or state execution is required for this regression.
	const first = 54966
	window := [...]struct {
		gap        uint64
		difficulty int64
	}{
		{0, 944306}, {1, 944767}, {9, 944767}, {2, 945228}, // 54966..54969
		{67, 942462}, {32, 941542}, {2, 942001}, {34, 941083}, // 54970..54973
		{31, 940165}, {32, 939247}, {12, 939247}, {10, 939247}, // 54974..54977
		{16, 939247}, {12, 939247}, {10, 939247}, {14, 939247}, // 54978..54981
		{1, 939705}, {4, 940163}, {22, 939704}, {10, 939704}, // 54982..54985
		{38, 938330}, {38, 936956}, {22, 936499}, {54, 934214}, // 54986..54989
		{15, 934214}, {6, 934670}, {7, 935126}, {38, 933758}, // 54990..54993
		{3, 934213}, {49, 932389}, {2, 932844}, {1, 933299}, // 54994..54997
		{10, 933299}, {10, 933299}, {7, 839969}, {4, 755972}, // 54998..55001
	}
	gen := &types.Header{
		Number: new(big.Int), Difficulty: big.NewInt(131072),
		UncleHash: types.EmptyUncleHash, GasLimit: 30_000_000,
		GasUsed: 15_000_000, BaseFee: big.NewInt(1_000_000_000),
	}
	var headers []*types.Header
	p := gen
	for i, v := range window {
		h := types.CopyHeader(p)
		h.ParentHash = p.Hash()
		h.Number.SetInt64(int64(first + i))
		h.Time += v.gap
		h.Difficulty.SetInt64(v.difficulty)
		headers = append(headers, h)
		p = h
	}

	engine := ethash.NewFaker()
	defer engine.Close()
	// Initialize lazy legacy transition getters before starting workers.
	_ = ethash.CalcDifficulty(genesis.Config, headers[33].Time, headers[32])
	// For each height also try the result of the inactive rule.
	for _, tc := range []struct {
		height int
		wrong  int64
	}{
		{54999, 839969}, // LWMA one block early
		{55000, 933754}, // EIP-100
		{55001, 840379}, // EIP-100
	} {
		for size := 1; size <= 3; size++ {
			t.Run(fmt.Sprintf("%d/batch%d", tc.height, size), func(t *testing.T) {
				db := rawdb.NewMemoryDatabase()
				defer db.Close()
				put := func(h *types.Header) {
					rawdb.WriteHeader(db, h)
					rawdb.WriteCanonicalHash(db, h.Hash(), h.Number.Uint64())
					rawdb.WriteHeadBlockHash(db, h.Hash())
				}
				put(gen)
				end := tc.height - first + 1
				for _, h := range headers[:end-size] {
					put(h)
				}
				hc, err := core.NewHeaderChain(db, genesis.Config, engine, func() bool { return false })
				if err != nil {
					t.Fatal(err)
				}
				batch := append([]*types.Header(nil), headers[end-size:end]...)
				if i, err := hc.ValidateHeaderChain(batch, 0); err != nil {
					t.Errorf("valid history rejected at index %d: %v", i, err)
				}
				bad := types.CopyHeader(batch[size-1])
				bad.Difficulty.SetInt64(tc.wrong)
				batch[size-1] = bad
				if i, err := hc.ValidateHeaderChain(batch, 0); i != size-1 || err == nil || !strings.Contains(err.Error(), "invalid difficulty") {
					t.Errorf("inactive difficulty %d: index %d, error %v", tc.wrong, i, err)
				}
			})
		}
	}
}
