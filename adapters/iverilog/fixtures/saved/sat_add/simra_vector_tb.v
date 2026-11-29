// Test bench of the Simra iverilog adapter (operation vectors). It is made from the bench of the block.
`timescale 1ns/1ps
module simra_vector_tb;
    reg clk = 0;
    reg [16:0] in_word;
    wire [8:0] out_word;
    reg [16:0] stim [0:4095];
    reg [8*1024-1:0] stim_file, out_file;
    integer n, k, f;
    sat_add dut (
        .clk(clk),
        .rst_n(in_word[16:16]),
        .a(in_word[15:8]),
        .b(in_word[7:0]),
        .y(out_word[8:1]),
        .ovf(out_word[0:0])
    );
    always #5 clk = ~clk;
    initial begin
        if (!$value$plusargs("stim=%s", stim_file) || !$value$plusargs("out=%s", out_file) || !$value$plusargs("cycles=%d", n)) begin
            $display("SIMRA_BENCH_ERROR: give +stim, +out and +cycles");
            $finish;
        end
        $readmemh(stim_file, stim, 0, n - 1);
        f = $fopen(out_file, "w");
        in_word = 17'd0;
        repeat (2) @(posedge clk);
        @(negedge clk);
        for (k = 0; k < n; k = k + 1) begin
            in_word = stim[k];
            @(posedge clk);
            @(negedge clk);
            $fdisplay(f, "%b", out_word);
        end
        $fclose(f);
        $display("SIMRA_BENCH_DONE %0d", n);
        $finish;
    end
endmodule
