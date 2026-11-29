// Test bench of the Simra iverilog adapter (operation vectors). It is made from the bench of the block.
`timescale 1ns/1ps
module simra_vector_tb;
    reg clk = 0;
    reg [8:0] in_word;
    wire [3:0] out_word;
    reg [8:0] stim [0:4095];
    reg [8*1024-1:0] stim_file, out_file;
    integer n, k, f;
    mux dut (
        .sel(in_word[8:8]),
        .a(in_word[7:4]),
        .b(in_word[3:0]),
        .y(out_word[3:0])
    );
    always #5 clk = ~clk;
    initial begin
        if (!$value$plusargs("stim=%s", stim_file) || !$value$plusargs("out=%s", out_file) || !$value$plusargs("cycles=%d", n)) begin
            $display("SIMRA_BENCH_ERROR: give +stim, +out and +cycles");
            $finish;
        end
        $readmemh(stim_file, stim, 0, n - 1);
        f = $fopen(out_file, "w");
        in_word = 9'd0;
        for (k = 0; k < n; k = k + 1) begin
            in_word = stim[k];
            #5 $fdisplay(f, "%b", out_word);
            #5;
        end
        $fclose(f);
        $display("SIMRA_BENCH_DONE %0d", n);
        $finish;
    end
endmodule
